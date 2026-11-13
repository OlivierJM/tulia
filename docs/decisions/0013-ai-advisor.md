# 0013 Optional AI advisor

- Status: accepted · 2026-11-12 · provider and model choice superseded by [0014](0014-openrouter-advisor.md)

## Context
Part F 9.3 allows an optional AI advisor behind a feature flag: sanitized input, Zod-validated output,
read-only, never executing anything; the product must be complete without it. Findings carry evidence
from customer servers, so sending them anywhere is a privacy decision for the workspace, not only the
instance.

## Decision
- Two switches: the instance sets `TULIA_AI_ADVISOR=1`, and an owner turns it on per workspace
  (Settings → Workspace). Off by default at both levels; the Explain button appears only when both are on.
- The only capability is explaining one finding (`POST /findings/:id/explain`, 20 per minute). The model
  receives the finding, its evidence and coarse server facts after Tulia's redactor has run and IP
  addresses, e-mail addresses and every server name, host and instance name are replaced. It gets no
  tools; its answer is text in a fixed shape.
- `ClaudeAdvisor` uses the official `@anthropic-ai/sdk` (`beta.messages.parse` with a Zod output format),
  model `claude-opus-5-5` at low effort, with the server-side refusal fallback (`fallbacks: "default"`).
  Credentials come from the SDK's usual environment chain (`ANTHROPIC_API_KEY` or an `ant auth login`
  profile); the client is created on first use so a misconfigured instance still starts.
- The answer is validated again with a stricter Zod schema (lengths, counts). Anything that fails,
  refuses or errors is reported as an error and nothing is shown.
- Fake mode (demo, E2E, tests) uses `FakeAdvisor`, so the build never calls the API. Each explanation is
  audited (`advisor.explained`).

## Consequences
Removing the flag removes the feature without touching anything else. Explanations cost API usage on the
instance owner's account. Data that the redactor and the substitutions miss could still leave the
instance, which is why the workspace switch states what is sent.
