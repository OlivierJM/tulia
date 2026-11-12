import { type Db, runSteps, runs, servers } from '@keelson/db';
import type { Tier } from '@keelson/shared';
import { eq } from 'drizzle-orm';
import type { AnyOperation } from '../catalog/types';
import { inputHash } from '../scripts';

export interface StepSpec {
  stepKey: string;
  title?: string;
  operationId: string;
  serverId: string | null;
  input: Record<string, unknown>;
  role?: 'source' | 'target' | 'none';
}

export interface CreateRunInput {
  workspaceId: string;
  kind: 'operation' | 'plan' | 'workflow';
  title: string;
  steps: StepSpec[];
  createdBy: string | null;
  migrationId?: string | null;
  planId?: string | null;
  planVersion?: number | null;
  workflow?: string | null;
}

/** Validates every step's input against its operation and stores the run as queued. */
export async function createRun(
  db: Db,
  registry: Map<string, AnyOperation>,
  input: CreateRunInput,
): Promise<string> {
  const prepared = await Promise.all(
    input.steps.map(async (s, i) => {
      const op = registry.get(s.operationId);
      if (!op) throw new Error(`Unknown operation ${s.operationId}`);
      const parsed = op.input.parse(s.input) as Record<string, unknown>;
      const server = s.serverId
        ? ((await db.select().from(servers).where(eq(servers.id, s.serverId)))[0] ?? null)
        : null;
      if (s.serverId && !server) throw new Error(`Server ${s.serverId} not found`);
      return {
        position: i,
        stepKey: s.stepKey,
        title: s.title ?? op.title,
        operationId: op.id,
        tier: op.tier as Tier,
        serverId: s.serverId,
        role: s.role ?? null,
        input: parsed,
        idempotencyKey: `${s.stepKey}:${op.idempotencyKey(parsed, server)}:${inputHash(parsed).slice(0, 12)}`,
      };
    }),
  );
  const [run] = await db
    .insert(runs)
    .values({
      workspaceId: input.workspaceId,
      kind: input.kind,
      title: input.title,
      createdBy: input.createdBy,
      migrationId: input.migrationId ?? null,
      planId: input.planId ?? null,
      planVersion: input.planVersion ?? null,
      workflow: input.workflow ?? null,
      operationId: input.kind === 'operation' ? (prepared[0]?.operationId ?? null) : null,
      serverId: input.kind === 'operation' ? (prepared[0]?.serverId ?? null) : null,
      input: input.kind === 'operation' ? (prepared[0]?.input ?? {}) : {},
    })
    .returning();
  if (prepared.length) {
    await db
      .insert(runSteps)
      .values(prepared.map((p) => ({ ...p, workspaceId: input.workspaceId, runId: run!.id })));
  }
  return run!.id;
}

/** How runs are executed: in-process (tests, single process) or through pg-boss (worker). */
export interface WorkflowRunner {
  enqueue(runId: string): Promise<void>;
}

export class InlineRunner implements WorkflowRunner {
  readonly settled: Promise<unknown>[] = [];
  constructor(private readonly execute: (runId: string) => Promise<unknown>) {}
  async enqueue(runId: string): Promise<void> {
    this.settled.push(this.execute(runId).catch(() => {}));
  }
  /** Waits for every run enqueued so far (tests). */
  async idle(): Promise<void> {
    while (this.settled.length) await this.settled.shift();
  }
}
