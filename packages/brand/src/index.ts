/**
 * Everything that names the product lives here, so a rename is a one-file change (Part B.1).
 */
export const brand = {
  name: 'Keelson',
  slug: 'keelson',
  tagline: 'Move and run your Lightsail fleet with confidence.',
  shortDescription:
    'Fleet operations and migrations for Laravel and PHP servers: discover, plan, approve, rehearse and cut over.',
  envPrefix: 'KEELSON_',
  cookiePrefix: 'keelson_',
  cliName: 'keelson',
  dockerImage: 'keelson',
  colors: {
    /** Deep teal brand accent (light theme). */
    accent: '#0f5f5c',
    /** Brand accent on dark backgrounds. */
    accentDark: '#3fb8ae',
    ink: '#0f172a',
  },
} as const;

export type Brand = typeof brand;

/** The keel profile mark as an SVG path, 32×32 viewBox. Shared by the React logo, favicon and docs. */
export const logoMarkPaths = {
  hull: 'M3 11h26l-3.2 6.6a6 6 0 0 1-5.4 3.4h-8.8a6 6 0 0 1-5.4-3.4z',
  keel: 'M14.5 21h3l-.6 8h-1.8z',
  mast: 'M15.25 3h1.5v8h-1.5z',
} as const;

export function faviconSvg(color: string = brand.colors.accent): string {
  const { hull, keel, mast } = logoMarkPaths;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><title>Keelson</title><path fill="${color}" d="${hull}"/><path fill="${color}" d="${keel}"/><path fill="${color}" opacity=".55" d="${mast}"/></svg>`;
}
