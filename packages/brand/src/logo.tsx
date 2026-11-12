import type { SVGProps } from 'react';
import { brand, logoMarkPaths } from './index';

/** Keel profile mark. Uses currentColor so it follows the theme. */
export function LogoMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false" {...props}>
      <path fill="currentColor" d={logoMarkPaths.hull} />
      <path fill="currentColor" d={logoMarkPaths.keel} />
      <path fill="currentColor" opacity={0.55} d={logoMarkPaths.mast} />
    </svg>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={className} style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <LogoMark width={22} height={22} />
      <span style={{ fontWeight: 650, letterSpacing: '-0.01em' }}>{brand.name}</span>
    </span>
  );
}
