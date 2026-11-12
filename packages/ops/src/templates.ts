/**
 * Server templates (Part G.3) live in templates/*.hbs and are rendered from the profile. Rendered
 * files are validated on the server before they are installed (nginx -t, visudo -cf, php-fpm -t).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Handlebars from 'handlebars';

export function templatesDir(): string {
  const candidates = [
    process.env.KEELSON_TEMPLATES_DIR,
    resolve(import.meta.dirname, 'templates'),
    resolve(import.meta.dirname, '../../../templates'),
    resolve(process.cwd(), 'templates'),
  ].filter((p): p is string => Boolean(p));
  for (const d of candidates) if (existsSync(join(d, 'nginx/laravel-site.conf.hbs'))) return d;
  throw new Error(`Templates not found (looked in ${candidates.join(', ')})`);
}

const cache = new Map<string, Handlebars.TemplateDelegate>();

export function render(name: string, data: Record<string, unknown>): string {
  let t = cache.get(name);
  if (!t) {
    t = Handlebars.compile(readFileSync(join(templatesDir(), name), 'utf8'), {
      noEscape: true,
      strict: true,
    });
    cache.set(name, t);
  }
  return t(data);
}
