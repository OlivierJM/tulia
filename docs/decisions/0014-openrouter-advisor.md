# 0014 AI advisor through OpenRouter

- Status: accepted · 2026-11-13 · supersedes the provider part of [0013](0013-ai-advisor.md)

## Context
ADR 0013 tied the advisor to one provider and one model. The team wants to pick and change models
freely (cost, quality, data-handling terms) without code changes.

## Decision
- The advisor calls OpenRouter's OpenAI-compatible `POST /api/v1/chat/completions` directly with
  `fetch`; no provider SDK. The answer is requested as `response_format: json_schema` (strict, generated
  from the Zod schema with `z.toJSONSchema`) and `provider.require_parameters: true`, so OpenRouter only
  routes to providers that honour it. The answer is still validated with the stricter Zod schema; anything
  else is an error and nothing is shown.
- Configuration: `OPENROUTER_API_KEY`, and `TULIA_AI_MODEL` for the instance default (`openrouter/auto`
  unless set). An owner can set a different model per workspace in Settings → Workspace; it is validated
  as a model slug, and the model used is recorded in the `advisor.explained` audit event and shown under
  each explanation.
- Everything else from 0013 stands: two switches, redacted input, read-only text, fake advisor in tests.

## Consequences
Any model on OpenRouter that supports structured outputs works; models that do not are rejected with a
clear message. Redacted findings now go to OpenRouter and the provider it routes to; choose models and
OpenRouter privacy settings (for example, excluding providers that train on prompts) accordingly.
