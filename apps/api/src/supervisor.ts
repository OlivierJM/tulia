/**
 * Container entry point: runs the API and the worker as two child processes and restarts a child
 * that crashes (with back-off). tini (PID 1) forwards signals here; we forward them to the children.
 */
import { type ChildProcess, fork } from 'node:child_process';
import { resolve } from 'node:path';
import { heapLimitArgs } from './process-limits';

interface Proc {
  name: string;
  script: string;
  child?: ChildProcess;
  restarts: number;
}

const procs: Proc[] = [
  { name: 'api', script: resolve(import.meta.dirname, 'main.js'), restarts: 0 },
  { name: 'worker', script: resolve(import.meta.dirname, 'worker.js'), restarts: 0 },
];
const heapArgs = heapLimitArgs();
let stopping = false;

function start(p: Proc): void {
  p.child = fork(p.script, [], {
    stdio: 'inherit',
    env: process.env,
    execArgv: [...process.execArgv, ...heapArgs],
  });
  p.child.on('exit', (code, signal) => {
    if (stopping) return;
    const delay = Math.min(30_000, 1000 * 2 ** p.restarts);
    p.restarts += 1;
    console.error(
      `[supervisor] ${p.name} exited (code ${code}, signal ${signal}); restarting in ${delay} ms`,
    );
    setTimeout(() => start(p), delay);
  });
  // Reset the back-off once a child has stayed up for a minute.
  setTimeout(() => {
    if (p.child?.exitCode === null) p.restarts = 0;
  }, 60_000).unref();
}

for (const p of procs) start(p);

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    stopping = true;
    for (const p of procs) p.child?.kill(sig);
    setTimeout(() => process.exit(0), 10_000).unref();
    Promise.all(
      procs.map(
        (p) => new Promise((r) => (p.child?.exitCode !== null ? r(null) : p.child.on('exit', r))),
      ),
    ).then(() => process.exit(0));
  });
}
