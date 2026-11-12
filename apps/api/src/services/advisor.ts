/**
 * Optional AI advisor (Part F 9.3). Explains a finding in plain English. Read-only: it never runs,
 * schedules or approves anything, and Keelson works fully without it. Off unless the instance sets
 * KEELSON_AI_ADVISOR=1 and an owner switches it on for the workspace (ADR 0013).
 *
 * Input is sanitized before it leaves the instance (secrets redacted, IP addresses, e-mail addresses
 * and server names replaced); output must pass a Zod schema or nothing is shown.
 */
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { redact } from '@keelson/ops';
import { z } from 'zod';

/** What the model is asked to produce (kept to plain types the structured-output format accepts). */
const adviceFormat = z.object({
  summary: z.string(),
  risk: z.enum(['low', 'medium', 'high']),
  whyItMatters: z.string(),
  checks: z.array(z.string()),
  howKeelsonHandlesIt: z.string(),
  caveats: z.array(z.string()),
});

/** What Keelson accepts and shows: the same shape with limits. */
export const adviceSchema = z.object({
  summary: z.string().min(1).max(1200),
  risk: z.enum(['low', 'medium', 'high']),
  whyItMatters: z.string().max(1500),
  checks: z.array(z.string().min(1).max(400)).max(8),
  howKeelsonHandlesIt: z.string().max(1000),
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
  readonly kind: 'claude' | 'fake';
  explain(input: AdvisorInput): Promise<Advice>;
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

const SYSTEM = `You explain findings from Keelson, a tool that audits and migrates Laravel/PHP servers on AWS Lightsail (from Bitnami stacks to plain Nginx + PHP-FPM).
The reader is an operator deciding what to do. Explain the finding in plain English: what it means, why it matters, what a person could look at to confirm it, and how Keelson's plan deals with it (backups, approvals, rehearsals, rollback) when that applies.
You are read-only. Never tell the reader to run destructive commands; suggested checks must only read state. Never invent facts that are not in the input; say what is unknown instead.
Values shown as [ip], [email], [server] or [redacted] were removed on purpose; do not guess them.
Keep the summary to two or three sentences and each check to one line.`;

/** Calls Claude through the official SDK; credentials come from the environment (ANTHROPIC_API_KEY or an `ant auth login` profile). */
export class ClaudeAdvisor implements Advisor {
  readonly kind = 'claude' as const;
  // Created on first use, so an instance without credentials still starts.
  private clientInstance: Anthropic | undefined;
  private get client(): Anthropic {
    this.clientInstance ??= new Anthropic({ timeout: 60_000, maxRetries: 2 });
    return this.clientInstance;
  }

  async explain(input: AdvisorInput): Promise<Advice> {
    let res: Awaited<ReturnType<Anthropic['beta']['messages']['parse']>>;
    try {
      res = await this.client.beta.messages.parse({
        model: 'claude-opus-5-5',
        max_tokens: 4000,
        // If a safety classifier declines, the API retries on its default fallback model.
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'low', format: betaZodOutputFormat(adviceFormat) },
        system: SYSTEM,
        messages: [{ role: 'user', content: JSON.stringify(input, null, 2) }],
      });
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError)
        throw new AdvisorError('The advisor has no valid API credentials on this instance.');
      if (err instanceof Anthropic.RateLimitError)
        throw new AdvisorError('The advisor is rate limited. Try again in a minute.');
      if (err instanceof Anthropic.APIError)
        throw new AdvisorError(`The advisor could not answer (HTTP ${err.status ?? 'error'}).`);
      if (err instanceof Anthropic.AnthropicError)
        throw new AdvisorError(
          'The advisor is not configured: set ANTHROPIC_API_KEY on this instance.',
        );
      throw new AdvisorError('The advisor could not be reached.');
    }
    if (res.stop_reason === 'refusal')
      throw new AdvisorError('The advisor declined to explain this finding.');
    const checked = adviceSchema.safeParse(res.parsed_output);
    if (!checked.success)
      throw new AdvisorError("The advisor's answer did not pass validation, so nothing is shown.");
    return checked.data;
  }
}

/** Deterministic advisor for the demo, E2E and tests. Records what it was sent. */
export class FakeAdvisor implements Advisor {
  readonly kind = 'fake' as const;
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
      howKeelsonHandlesIt: input.finding.blocking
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
