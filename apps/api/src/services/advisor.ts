/**
 * Optional AI advisor (Part F 9.3). Explains a finding in plain English. Read-only: it never runs,
 * schedules or approves anything, and Tulia works fully without it. Off unless the instance sets
 * TULIA_AI_ADVISOR=1 and an owner switches it on for the workspace (ADR 0013, 0014). Models are
 * reached through OpenRouter, so any model it offers can be used.
 *
 * Input is sanitized before it leaves the instance (secrets redacted, IP addresses, e-mail addresses
 * and server names replaced); output must pass a Zod schema or nothing is shown.
 */
import { redact } from '@tulia/ops';
import { z } from 'zod';

/** What the model is asked to produce (kept to plain types the structured-output format accepts). */
const adviceFormat = z.strictObject({
  summary: z.string(),
  risk: z.enum(['low', 'medium', 'high']),
  whyItMatters: z.string(),
  checks: z.array(z.string()),
  howTuliaHandlesIt: z.string(),
  caveats: z.array(z.string()),
});

/** What Tulia accepts and shows: the same shape with limits. */
export const adviceSchema = z.object({
  summary: z.string().min(1).max(1200),
  risk: z.enum(['low', 'medium', 'high']),
  whyItMatters: z.string().max(1500),
  checks: z.array(z.string().min(1).max(400)).max(8),
  howTuliaHandlesIt: z.string().max(1000),
  caveats: z.array(z.string().max(400)).max(5),
});
export type Advice = z.infer<typeof adviceSchema>;

export interface AdvisorInput {
  finding: {
    rule: string;
    severity: string;
    source: string;
    title: string;
    message: string;
    evidence: unknown;
    blocking: boolean;
  };
  server: { role: string; os: string | null; phpVersion: string | null; policy: string } | null;
}

export interface Advisor {
  readonly kind: 'openrouter' | 'fake';
  /** The model used when the workspace does not choose one. */
  readonly defaultModel: string;
  explain(input: AdvisorInput, options?: { model?: string | undefined }): Promise<Advice>;
}

export class AdvisorError extends Error {}

const IPV4 = /\b(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?\b/g;
const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;

/** Redacts secrets and replaces identifying values before anything is sent. */
export function sanitizeText(text: string, names: string[] = []): string {
  let out = redact(text).replace(IPV4, '[ip]').replace(EMAIL, '[email]');
  for (const n of names.filter((x) => x.length >= 3).sort((a, b) => b.length - a.length))
    out = out.split(n).join('[server]');
  return out;
}

export function sanitizeInput(input: AdvisorInput, names: string[]): AdvisorInput {
  const clean = (v: unknown): unknown =>
    typeof v === 'string'
      ? sanitizeText(v, names)
      : Array.isArray(v)
        ? v.map(clean)
        : v && typeof v === 'object'
          ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)]))
          : v;
  return clean(input) as AdvisorInput;
}

const SYSTEM = `You explain findings from Tulia, a tool that audits and migrates Laravel/PHP servers on AWS Lightsail (from Bitnami stacks to plain Nginx + PHP-FPM).
The reader is an operator deciding what to do. Explain the finding in plain English: what it means, why it matters, what a person could look at to confirm it, and how Tulia's plan deals with it (backups, approvals, rehearsals, rollback) when that applies.
You are read-only. Never tell the reader to run destructive commands; suggested checks must only read state. Never invent facts that are not in the input; say what is unknown instead.
Values shown as [ip], [email], [server] or [redacted] were removed on purpose; do not guess them.
Keep the summary to two or three sentences and each check to one line.`;

export interface OpenRouterOptions {
  apiKey: string | undefined;
  /** Default model, e.g. `openrouter/auto` or a provider/model slug from openrouter.ai/models. */
  model: string;
  baseUrl?: string;
  /** Injected in tests; the global fetch otherwise. */
  fetch?: typeof fetch;
  timeoutMs?: number;
}

/**
 * Calls any model through OpenRouter's OpenAI-compatible chat completions API, asking for a JSON
 * schema response. The model comes from the workspace setting, else TULIA_AI_MODEL.
 */
export class OpenRouterAdvisor implements Advisor {
  readonly kind = 'openrouter' as const;
  private readonly schema = (() => {
    const { $schema: _drop, ...rest } = z.toJSONSchema(adviceFormat) as Record<string, unknown>;
    return rest;
  })();

  constructor(private readonly opts: OpenRouterOptions) {}

  get defaultModel(): string {
    return this.opts.model;
  }

  async explain(
    input: AdvisorInput,
    options: { model?: string | undefined } = {},
  ): Promise<Advice> {
    if (!this.opts.apiKey)
      throw new AdvisorError(
        'The advisor is not configured: set OPENROUTER_API_KEY on this instance.',
      );
    const model = options.model || this.opts.model;
    const doFetch = this.opts.fetch ?? fetch;
    let res: Response;
    try {
      res = await doFetch(
        `${this.opts.baseUrl ?? 'https://openrouter.ai/api/v1'}/chat/completions`,
        {
          method: 'POST',
          headers: {
            authorization: `Bearer ${this.opts.apiKey}`,
            'content-type': 'application/json',
            'x-title': 'Tulia',
          },
          body: JSON.stringify({
            model,
            max_tokens: 4000,
            messages: [
              { role: 'system', content: SYSTEM },
              { role: 'user', content: JSON.stringify(input, null, 2) },
            ],
            response_format: {
              type: 'json_schema',
              json_schema: { name: 'advice', strict: true, schema: this.schema },
            },
            // Only route to providers that honour the requested response format.
            provider: { require_parameters: true },
          }),
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 90_000),
        },
      );
    } catch {
      throw new AdvisorError('The advisor could not be reached.');
    }
    if (!res.ok) {
      const status = res.status;
      if (status === 401)
        throw new AdvisorError('The OpenRouter API key on this instance is not valid.');
      if (status === 402) throw new AdvisorError('The OpenRouter account is out of credits.');
      if (status === 429)
        throw new AdvisorError('The advisor is rate limited. Try again in a minute.');
      if (status === 400 || status === 404)
        throw new AdvisorError(
          `OpenRouter rejected the request for model "${model}". Check the model name, and that it supports structured outputs.`,
        );
      throw new AdvisorError(`The advisor could not answer (HTTP ${status}).`);
    }
    const body = (await res.json().catch(() => null)) as {
      choices?: { message?: { content?: string | null; refusal?: string | null } }[];
    } | null;
    const message = body?.choices?.[0]?.message;
    if (message?.refusal) throw new AdvisorError('The model declined to explain this finding.');
    let raw: unknown = null;
    try {
      raw = JSON.parse(message?.content ?? '');
    } catch {
      raw = null;
    }
    const checked = adviceSchema.safeParse(raw);
    if (!checked.success)
      throw new AdvisorError("The advisor's answer did not pass validation, so nothing is shown.");
    return checked.data;
  }
}

/** Deterministic advisor for the demo, E2E and tests. Records what it was sent. */
export class FakeAdvisor implements Advisor {
  readonly kind = 'fake' as const;
  readonly defaultModel = 'simulated';
  readonly received: AdvisorInput[] = [];
  /** Tests set this to return something that must fail validation. */
  nextRaw: unknown = null;

  async explain(input: AdvisorInput): Promise<Advice> {
    this.received.push(structuredClone(input));
    const raw = this.nextRaw ?? {
      summary: `${input.finding.title}. This is a simulated explanation from the demo advisor.`,
      risk:
        input.finding.severity === 'critical' || input.finding.severity === 'high'
          ? 'high'
          : 'medium',
      whyItMatters: input.finding.message,
      checks: ['Open the evidence on the finding and confirm the path or value it names.'],
      howTuliaHandlesIt: input.finding.blocking
        ? 'The plan cannot be approved until this is resolved.'
        : 'The plan includes steps that address it on the new server.',
      caveats: ['Simulated: no model was called.'],
    };
    this.nextRaw = null;
    const checked = adviceSchema.safeParse(raw);
    if (!checked.success)
      throw new AdvisorError("The advisor's answer did not pass validation, so nothing is shown.");
    return checked.data;
  }
}
