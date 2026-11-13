import { describe, expect, it } from 'vitest';
import { AdvisorError, type AdvisorInput, OpenRouterAdvisor } from './advisor';

const input: AdvisorInput = {
  finding: {
    rule: 'drift.strict_host_key_checking',
    severity: 'high',
    source: 'drift',
    title: 'Deploy uses StrictHostKeyChecking no',
    message: 'ssh skips host key checks',
    evidence: { file: 'deploy.sh' },
    blocking: false,
  },
  server: null,
};
const advice = {
  summary: 'CI trusts any host key.',
  risk: 'high',
  whyItMatters: 'A spoofed host could receive the deploy.',
  checks: ['Read the ssh line in deploy.sh.'],
  howTuliaHandlesIt: 'The kit pins the host key.',
  caveats: [],
};

function fakeFetch(status: number, body: unknown, seen: { url?: string; init?: RequestInit } = {}) {
  return (async (url: string, init: RequestInit) => {
    seen.url = url;
    seen.init = init;
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
}
const reply = (content: unknown) => ({
  choices: [
    { message: { content: typeof content === 'string' ? content : JSON.stringify(content) } },
  ],
});

describe('OpenRouterAdvisor', () => {
  it('asks the chosen model for a JSON-schema answer and validates it', async () => {
    const seen: { url?: string; init?: RequestInit } = {};
    const a = new OpenRouterAdvisor({
      apiKey: 'sk-or-test',
      model: 'openrouter/auto',
      fetch: fakeFetch(200, reply(advice), seen),
    });
    const out = await a.explain(input, { model: 'openai/gpt-5' });
    expect(out.risk).toBe('high');
    expect(seen.url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect((seen.init?.headers as Record<string, string> | undefined)?.authorization).toBe(
      'Bearer sk-or-test',
    );
    const body = JSON.parse(String(seen.init?.body));
    expect(body.model).toBe('openai/gpt-5');
    expect(body.response_format.type).toBe('json_schema');
    expect(body.response_format.json_schema.strict).toBe(true);
    expect(body.response_format.json_schema.schema.additionalProperties).toBe(false);
    expect(body.provider.require_parameters).toBe(true);
  });

  it('uses the instance default model when the workspace has none', async () => {
    const seen: { init?: RequestInit } = {};
    const a = new OpenRouterAdvisor({
      apiKey: 'k',
      model: 'openrouter/auto',
      fetch: fakeFetch(200, reply(advice), seen),
    });
    await a.explain(input, { model: undefined });
    expect(JSON.parse(String(seen.init?.body)).model).toBe('openrouter/auto');
  });

  it('refuses to run without an API key', async () => {
    const a = new OpenRouterAdvisor({ apiKey: undefined, model: 'x', fetch: fakeFetch(200, {}) });
    await expect(a.explain(input)).rejects.toThrow(/OPENROUTER_API_KEY/);
  });

  it.each([
    [401, /not valid/],
    [402, /out of credits/],
    [429, /rate limited/],
    [404, /rejected the request for model/],
    [500, /HTTP 500/],
  ])('explains HTTP %s', async (status, message) => {
    const a = new OpenRouterAdvisor({ apiKey: 'k', model: 'm', fetch: fakeFetch(status, {}) });
    await expect(a.explain(input)).rejects.toThrow(message);
  });

  it('shows nothing when the answer is not valid JSON or fails the schema', async () => {
    for (const content of ['not json', { ...advice, risk: 'catastrophic' }, { summary: '' }]) {
      const a = new OpenRouterAdvisor({
        apiKey: 'k',
        model: 'm',
        fetch: fakeFetch(200, reply(content)),
      });
      await expect(a.explain(input)).rejects.toBeInstanceOf(AdvisorError);
    }
  });

  it('reports a refusal', async () => {
    const a = new OpenRouterAdvisor({
      apiKey: 'k',
      model: 'm',
      fetch: fakeFetch(200, { choices: [{ message: { content: null, refusal: 'no' } }] }),
    });
    await expect(a.explain(input)).rejects.toThrow(/declined/);
  });
});
