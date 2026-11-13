import { useMutation } from '@tanstack/react-query';
import { Button } from '@tulia/ui';
import { Sparkles } from 'lucide-react';
import { useState } from 'react';
import { type Advice, useAdvisor } from '../lib/advisor';
import { api, errorMessage } from '../lib/api';

const riskLabel = { low: 'Low risk', medium: 'Medium risk', high: 'High risk' } as const;

/** "Explain" on a finding when the optional AI advisor is on (ADR 0013). Read-only text. */
export function ExplainFinding({ findingId }: { findingId: string }) {
  const advisor = useAdvisor();
  const [open, setOpen] = useState(false);
  const explain = useMutation({
    mutationFn: () =>
      api<{ advice: Advice; disclaimer: string; provider: string; model: string }>(
        `/findings/${findingId}/explain`,
        { method: 'POST' },
      ),
  });
  if (!advisor.data?.enabled) return null;
  if (!open)
    return (
      <div>
        <Button
          size="sm"
          variant="ghost"
          onClick={() => {
            setOpen(true);
            explain.mutate();
          }}
        >
          <Sparkles aria-hidden="true" />
          Explain
        </Button>
      </div>
    );
  return (
    <section
      aria-label="Advisor explanation"
      aria-busy={explain.isPending}
      className="flex flex-col gap-2 rounded-md border border-border bg-muted/40 p-3 text-sm"
    >
      {explain.isPending ? (
        <p className="text-muted-foreground">Asking the advisor…</p>
      ) : explain.error ? (
        <p className="text-attention">{errorMessage(explain.error)}</p>
      ) : explain.data ? (
        <>
          <p>
            <span className="font-medium">{riskLabel[explain.data.advice.risk]}.</span>{' '}
            {explain.data.advice.summary}
          </p>
          {explain.data.advice.whyItMatters ? <p>{explain.data.advice.whyItMatters}</p> : null}
          {explain.data.advice.checks.length ? (
            <div>
              <p className="text-xs text-muted-foreground">To confirm it (reads only)</p>
              <ul className="list-disc pl-5">
                {explain.data.advice.checks.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {explain.data.advice.howTuliaHandlesIt ? (
            <p>
              <span className="text-xs text-muted-foreground">In the plan: </span>
              {explain.data.advice.howTuliaHandlesIt}
            </p>
          ) : null}
          {explain.data.advice.caveats.map((c) => (
            <p key={c} className="text-xs text-muted-foreground">
              {c}
            </p>
          ))}
          <p className="text-xs text-muted-foreground">
            {explain.data.disclaimer} Answered by{' '}
            <span className="font-mono">{explain.data.model}</span>.
          </p>
        </>
      ) : null}
      <div>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Hide
        </Button>
      </div>
    </section>
  );
}
