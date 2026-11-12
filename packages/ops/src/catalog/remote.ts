/** Runs an operation script on one of the run's servers from inside an `execute` function. */
import { loadScript } from '../scripts';
import { results } from './results';
import type { OpContext, ServerRow } from './types';

export async function runScript(
  ctx: OpContext,
  server: ServerRow,
  script: string,
  args: string[],
  opts: { stdin?: string | Buffer; timeoutMs?: number } = {},
) {
  const { executor, target } = await ctx.connect(server);
  const res = await executor.exec(target, {
    script: loadScript(script).content,
    args,
    ...(opts.stdin === undefined ? {} : { stdin: opts.stdin }),
    timeoutMs: opts.timeoutMs ?? 300_000,
    sudo: true,
    signal: ctx.signal,
    onOutput: (c) => ctx.log(c),
  });
  if (res.code !== 0) {
    const last = res.stderr.trim().split('\n').slice(-3).join(' ').trim();
    throw new Error(last || `${script} failed on ${server.name}.`);
  }
  const changes = res.stdout
    .split('\n')
    .filter((l) => l.startsWith('::change:: '))
    .map((l) => l.slice(11).trim());
  return { results: results(res.stdout), changes, connection: { executor, target } };
}
