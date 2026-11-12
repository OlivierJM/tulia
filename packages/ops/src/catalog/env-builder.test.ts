import { describe, expect, it } from 'vitest';
import { buildTargetEnv } from './restore';

const source = `APP_NAME=Sekela
APP_ENV=staging
APP_KEY=base64:Zml4dHVyZS1hcHAta2V5LXNob3VsZC1uZXZlci1sZWFrIQ==
APP_DEBUG=true
DB_CONNECTION=mysql
DB_HOST=127.0.0.1
DB_DATABASE= sekela
DB_USERNAME=root
DB_PASSWORD=fixture-db-password-9f8e7d
SESSION_DRIVER=database
SESSION_LIFETIME=120
BACKUP_TEMP_PATH=/opt/bitnami/nginx/html/storage/app/backup-temp
SESSION_DRIVER=file
SESSION_LIFETIME=60
`;

describe('target .env builder (G.7)', () => {
  const r = buildTargetEnv(source, {
    database: 'sekela',
    appUser: 'sekela_app',
    password: 'new-strong-password-0123456789',
    baseDirectory: '/var/www/sekela',
    sourceBaseDirectory: '/opt/bitnami/nginx/html',
  });
  const lines = r.content.trim().split('\n');
  const get = (k: string) => lines.filter((l) => l.startsWith(`${k}=`));

  it('turns debug off and keeps APP_KEY', () => {
    expect(get('APP_DEBUG')).toEqual(['APP_DEBUG=false']);
    expect(get('APP_KEY')).toEqual([
      'APP_KEY=base64:Zml4dHVyZS1hcHAta2V5LXNob3VsZC1uZXZlci1sZWFrIQ==',
    ]);
  });

  it('removes the duplicate SESSION lines keeping the first values', () => {
    expect(get('SESSION_DRIVER')).toEqual(['SESSION_DRIVER=database']);
    expect(get('SESSION_LIFETIME')).toEqual(['SESSION_LIFETIME=120']);
  });

  it('trims DB_DATABASE and switches to the least-privilege user', () => {
    expect(get('DB_DATABASE')).toEqual(['DB_DATABASE=sekela']);
    expect(get('DB_USERNAME')).toEqual(['DB_USERNAME=sekela_app']);
    expect(get('DB_PASSWORD')).toEqual(['DB_PASSWORD=new-strong-password-0123456789']);
    expect(r.content).not.toContain('fixture-db-password-9f8e7d');
  });

  it('rewrites Bitnami paths', () => {
    expect(get('BACKUP_TEMP_PATH')).toEqual([
      'BACKUP_TEMP_PATH=/var/www/sekela/storage/app/backup-temp',
    ]);
  });

  it('reports every change by key name only', () => {
    const joined = r.changes.join('\n');
    for (const k of [
      'APP_DEBUG',
      'SESSION_DRIVER',
      'SESSION_LIFETIME',
      'DB_DATABASE',
      'DB_USERNAME',
      'DB_PASSWORD',
      'BACKUP_TEMP_PATH',
    ])
      expect(joined).toContain(k);
    expect(joined).not.toContain('new-strong-password');
    expect(joined).not.toContain('fixture-db-password');
  });
});
