// Small helpers shared by the developer scripts. No dependencies beyond Node itself.
import { spawn, spawnSync } from 'node:child_process';

export const color = {
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
};

export function step(title) {
  console.log(`\n${color.bold('▸')} ${title}`);
}

/** Run a command and stream its output. Exits the process on failure unless allowFailure is set. */
export function run(cmd, args, { allowFailure = false, env = {} } = {}) {
  console.log(color.dim(`$ ${cmd} ${args.join(' ')}`));
  const res = spawnSync(cmd, args, {
    stdio: 'inherit',
    env: { ...process.env, CI: process.env.CI ?? '1', ...env },
  });
  if (res.status !== 0 && !allowFailure) {
    console.error(color.red(`✗ ${cmd} ${args.join(' ')} failed (exit ${res.status})`));
    process.exit(res.status ?? 1);
  }
  return res.status === 0;
}

export function capture(cmd, args) {
  const res = spawnSync(cmd, args, { encoding: 'utf8' });
  return { ok: res.status === 0, out: (res.stdout ?? '').trim(), err: (res.stderr ?? '').trim() };
}

/** Start long-running processes with prefixed output; stop them all on Ctrl+C. */
export function runParallel(procs) {
  const children = procs.map(({ name, cmd, args, env }) => {
    const child = spawn(cmd, args, {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const prefix = `[${name}]`.padEnd(9);
    const pipe = (stream) =>
      stream.on('data', (buf) => {
        for (const line of buf.toString().split('\n'))
          if (line) console.log(`${color.dim(prefix)} ${line}`);
      });
    pipe(child.stdout);
    pipe(child.stderr);
    child.on('exit', (code) => console.log(`${prefix} exited with ${code}`));
    return child;
  });
  const stop = () => {
    for (const c of children) c.kill('SIGTERM');
    process.exit(0);
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

export const DEV_DATABASE_URL = 'postgres://keelson:keelson@127.0.0.1:54329/keelson';
