import {
  type PlanStep,
  type Stage,
  sectionLabels,
  stageLabels,
  stages,
  tierExplanations,
  tierLabels,
} from '@tulia/shared';
import { Badge, cn, Tooltip } from '@tulia/ui';
import { Check, CircleDot, Info } from 'lucide-react';

const tierVariant = {
  read: 'read',
  additive: 'additive',
  destructive: 'destructive',
  cutover: 'cutover',
} as const;

/** Horizontal stage tracker: Discover → Plan → Set up new server → Restore → Test deploys → Go live → Monitor. */
export function StageTracker({ current }: { current: Stage | 'done' }) {
  const idx = current === 'done' ? stages.length : stages.indexOf(current);
  return (
    <ol className="flex w-full flex-wrap items-center gap-y-3" aria-label="Migration stages">
      {stages.map((s, i) => {
        const done = i < idx;
        const active = i === idx;
        return (
          <li
            key={s}
            className="flex flex-1 items-center gap-2"
            aria-current={active ? 'step' : undefined}
          >
            <span
              className={cn(
                'flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-medium',
                done && 'border-accent bg-accent text-accent-foreground',
                active && 'border-accent bg-accent-soft text-accent-soft-foreground',
                !done && !active && 'border-border-strong text-muted-foreground',
              )}
            >
              {done ? (
                <Check className="size-3.5" aria-hidden="true" />
              ) : active ? (
                <CircleDot className="size-3.5" aria-hidden="true" />
              ) : (
                i + 1
              )}
            </span>
            <span
              className={cn(
                'whitespace-nowrap text-sm',
                active ? 'font-semibold' : 'text-muted-foreground',
              )}
            >
              {stageLabels[s]}
              {done ? <span className="sr-only"> (done)</span> : null}
            </span>
            {i < stages.length - 1 ? (
              <span
                aria-hidden="true"
                className={cn('mx-2 hidden h-px flex-1 lg:block', done ? 'bg-accent' : 'bg-border')}
              />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

export function TierBadge({ tier }: { tier: PlanStep['tier'] }) {
  return (
    <Tooltip content={tierExplanations[tier]}>
      <Badge variant={tierVariant[tier]} tabIndex={0}>
        {tierLabels[tier]}
      </Badge>
    </Tooltip>
  );
}

/** Plan review (D.4 #3): grouped by stage, tier badges, "why this step" on each. */
export function PlanReview({
  steps,
  names,
}: {
  steps: PlanStep[];
  names: { source: string; target: string };
}) {
  return (
    <div className="flex flex-col gap-6">
      {[...stages, 'rollback' as const]
        .filter((s) => steps.some((x) => x.stage === s))
        .map((stage) => (
          <section key={stage} aria-labelledby={`plan-${stage}`}>
            <h3 id={`plan-${stage}`} className="mb-2 text-sm font-semibold">
              {sectionLabels[stage]}
            </h3>
            <ol className="flex flex-col divide-y divide-border rounded-md border border-border bg-surface-raised">
              {steps
                .filter((x) => x.stage === stage)
                .map((s) => (
                  <li
                    key={s.key}
                    className="flex flex-col gap-1.5 p-3 sm:flex-row sm:items-start sm:gap-4"
                  >
                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                      <span className="flex flex-wrap items-center gap-2 text-sm font-medium">
                        {s.title}
                        <TierBadge tier={s.tier} />
                      </span>
                      <p className="flex gap-1.5 text-sm text-muted-foreground">
                        <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                        <span>
                          <span className="sr-only">Why: </span>
                          {s.why}
                        </span>
                      </p>
                    </div>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {s.server === 'source'
                        ? names.source
                        : s.server === 'target'
                          ? names.target
                          : 'AWS / GitHub'}
                      <span className="block font-mono">{s.operationId}</span>
                    </span>
                  </li>
                ))}
            </ol>
          </section>
        ))}
    </div>
  );
}
