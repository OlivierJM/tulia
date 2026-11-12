import { brand } from '@keelson/brand';
import { LogoMark } from '@keelson/brand/logo';
import type { ReactNode } from 'react';

/** Calm, centred frame for sign-in and first-run setup. */
export function AuthLayout({ children, wide = false }: { children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-h-dvh flex-col bg-surface">
      <header className="flex items-center gap-2 px-6 py-5 text-accent">
        <LogoMark width={24} height={24} />
        <span className="font-semibold text-foreground">{brand.name}</span>
      </header>
      <main id="main" className="flex flex-1 items-start justify-center px-4 pb-16 pt-6 md:pt-12">
        <div className={wide ? 'w-full max-w-3xl' : 'w-full max-w-sm'}>{children}</div>
      </main>
      <footer className="px-6 py-4 text-center text-xs text-muted-foreground">
        {brand.tagline}
      </footer>
    </div>
  );
}
