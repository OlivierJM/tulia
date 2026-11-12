#!/usr/bin/env node
// Bundles an app entry point (TypeScript) into dist/ with esbuild. Workspace packages (@keelson/*)
// are compiled in; npm dependencies stay external and are installed by `pnpm deploy` in the image.
import { readFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { build } from 'esbuild';

// Arguments are `entry.ts` or `name=entry.ts` (output dist/<name>.js).
const args = process.argv.slice(2);
if (args.length === 0) {
  console.error('usage: bundle.mjs [name=]<entry.ts> [...]');
  process.exit(1);
}
const entries = args.map((a) => {
  const [name, path] = a.includes('=') ? a.split('=') : [basename(a).replace(/\.ts$/, ''), a];
  return { out: name, in: path };
});

const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));

await build({
  entryPoints: entries,
  outdir: 'dist',
  bundle: true,
  platform: 'node',
  target: 'node24',
  format: 'esm',
  sourcemap: true,
  logLevel: 'warning',
  loader: { '.sh': 'text', '.yaml': 'text', '.hbs': 'text', '.sql': 'text' },
  define: { 'process.env.KEELSON_VERSION': JSON.stringify(pkg.version) },
  banner: {
    js: "import { createRequire as __kcr } from 'node:module'; const require = __kcr(import.meta.url);",
  },
  plugins: [
    {
      name: 'externalize-npm',
      setup(b) {
        b.onResolve({ filter: /^[^./]/ }, (a) =>
          a.path.startsWith('@keelson/') ? undefined : { path: a.path, external: true },
        );
      },
    },
  ],
});
console.log(`bundled ${entries.map((e) => e.out).join(', ')} → dist/`);
