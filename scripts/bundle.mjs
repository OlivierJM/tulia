#!/usr/bin/env node
// Bundles an app entry point (TypeScript) into dist/ with esbuild. Workspace packages (@keelson/*)
// are compiled in; npm dependencies stay external and are installed by `pnpm deploy` in the image.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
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

const result = await build({
  metafile: true,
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
// Every external import must resolve from this app, or the bundle fails at runtime (and in the image).
const externals = new Set();
for (const out of Object.values(result.metafile.outputs)) {
  for (const imp of out.imports)
    if (imp.external && !imp.path.startsWith('node:')) externals.add(imp.path);
}
const req = createRequire(resolve('package.json'));
const pkgName = (p) => (p.startsWith('@') ? p.split('/').slice(0, 2).join('/') : p.split('/')[0]);
// Production images install `dependencies` only (pnpm deploy --prod), so a devDependency is missing there.
const runtime = new Set(Object.keys(pkg.dependencies ?? {}));
const devOnly = [...new Set([...externals].map(pkgName))].filter(
  (name) => !runtime.has(name) && (pkg.devDependencies ?? {})[name],
);
if (devOnly.length) {
  console.error(
    `These packages are imported by the bundle but are only devDependencies of ${pkg.name}: ${devOnly.join(', ')}`,
  );
  console.error(`Move them with: pnpm --filter ${pkg.name} add ${devOnly.join(' ')}`);
  process.exit(1);
}
const missing = [...new Set([...externals].map(pkgName))].filter((name) => {
  try {
    req.resolve(`${name}/package.json`);
    return false;
  } catch {
    try {
      req.resolve(name);
      return false;
    } catch {
      return true;
    }
  }
});
if (missing.length) {
  console.error(
    `These packages are imported by the bundle but are not dependencies of ${pkg.name}: ${missing.join(', ')}`,
  );
  console.error(`Add them with: pnpm --filter ${pkg.name} add ${missing.join(' ')}`);
  process.exit(1);
}
console.log(`bundled ${entries.map((e) => e.out).join(', ')} → dist/`);
