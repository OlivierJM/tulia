import { Button, cn, type Status, StatusBadge } from '@keelson/ui';
import { Check, Copy } from 'lucide-react';
import { type ReactNode, type SelectHTMLAttributes, useState } from 'react';
import { toast } from 'sonner';

export function CopyButton({
  value,
  label = 'Copy',
  className,
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      variant="secondary"
      size="sm"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          toast.error('Copy failed. Select the text and copy it by hand.');
        }
      }}
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
      {copied ? 'Copied' : label}
    </Button>
  );
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cn(
        'h-9 w-full rounded-md border border-input bg-surface-raised px-2.5 text-sm text-foreground focus-visible:border-ring',
        className,
      )}
      {...props}
    />
  );
}

export function CodeBlock({ children, className }: { children: ReactNode; className?: string }) {
  return (
    // biome-ignore lint/a11y/noNoninteractiveTabindex: scrollable regions must be keyboard-focusable (axe scrollable-region-focusable)
    <pre
      tabIndex={0}
      className={cn(
        'max-h-96 overflow-auto rounded-md bg-code-bg p-4 font-mono text-xs leading-relaxed text-code-fg',
        className,
      )}
    >
      {children}
    </pre>
  );
}

export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-sm text-foreground">
        {children ?? <span className="text-muted-foreground">Unknown</span>}
      </dd>
    </div>
  );
}

export function policyStatus(policy: string): { status: Status; label: string } {
  if (policy === 'compliant') return { status: 'healthy', label: 'Compliant' };
  if (policy === 'non_compliant') return { status: 'blocked', label: 'Below policy' };
  return { status: 'unknown', label: 'Not checked' };
}

export function PolicyBadge({ policy }: { policy: string }) {
  const p = policyStatus(policy);
  return <StatusBadge status={p.status} label={p.label} />;
}

export function FormError({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <p
      role="alert"
      className="rounded-md border border-blocked/40 bg-blocked-soft px-3 py-2 text-sm text-blocked"
    >
      {message}
    </p>
  );
}
