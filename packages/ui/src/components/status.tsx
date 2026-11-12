import { CircleAlert, CircleCheck, CircleDashed, CircleHelp, CircleX, Loader } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../cn';

/** The five statuses used everywhere in the product (Part D.1 #2). */
export type Status = 'healthy' | 'attention' | 'blocked' | 'unknown' | 'running';

export const statusLabel: Record<Status, string> = {
  healthy: 'Healthy',
  attention: 'Needs attention',
  blocked: 'Blocked',
  unknown: 'Unknown',
  running: 'Running',
};

const styles: Record<Status, string> = {
  healthy: 'bg-healthy-soft text-healthy',
  attention: 'bg-attention-soft text-attention',
  blocked: 'bg-blocked-soft text-blocked',
  unknown: 'bg-unknown-soft text-unknown',
  running: 'bg-running-soft text-running',
};

const icons: Record<Status, ReactNode> = {
  healthy: <CircleCheck aria-hidden="true" />,
  attention: <CircleAlert aria-hidden="true" />,
  blocked: <CircleX aria-hidden="true" />,
  unknown: <CircleHelp aria-hidden="true" />,
  running: <Loader aria-hidden="true" className="motion-safe:animate-spin" />,
};

/** Colour is never the only signal: every badge has an icon and a text label. */
export function StatusBadge({
  status,
  label,
  className,
}: {
  status: Status;
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium [&_svg]:size-3.5',
        styles[status],
        className,
      )}
    >
      {icons[status]}
      {label ?? statusLabel[status]}
    </span>
  );
}

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';

const severityStatus: Record<Severity, Status> = {
  critical: 'blocked',
  high: 'blocked',
  medium: 'attention',
  low: 'unknown',
  info: 'unknown',
};

export function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <StatusBadge
      status={severityStatus[severity]}
      label={severity.charAt(0).toUpperCase() + severity.slice(1)}
    />
  );
}

export function PendingDot() {
  return <CircleDashed aria-hidden="true" className="size-4 text-muted-foreground" />;
}
