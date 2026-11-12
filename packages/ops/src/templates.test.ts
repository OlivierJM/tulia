import { describe, expect, it } from 'vitest';
import { render } from './templates';

describe('templates', () => {
  it('renders the Nginx site with $realpath_root and the profile values', () => {
    const out = render('nginx/laravel-site.conf.hbs', {
      profileName: 'sekela-staging',
      profileVersion: 1,
      domain: 'testapi.sekela.app',
      certPath: '/etc/ssl/certs/ssl-cert-snakeoil.pem',
      keyPath: '/etc/ssl/private/ssl-cert-snakeoil.key',
      baseDirectory: '/var/www/sekela',
      uploadLimit: '40M',
      fpmSocket: '/run/php/php8.3-fpm.sock',
    });
    expect(out).toContain('root /var/www/sekela/current/public;');
    expect(out).toContain('fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;');
    expect(out).toContain('fastcgi_pass unix:/run/php/php8.3-fpm.sock;');
    expect(out).toContain('client_max_body_size 40M;');
  });

  it('renders sudoers from the allowlist only', () => {
    const out = render('sudoers/deploy.hbs', {
      profileName: 'x',
      profileVersion: 1,
      user: 'deploy',
      commands: ['/usr/bin/systemctl reload php8.3-fpm', '/usr/bin/systemctl reload nginx'],
    });
    expect(
      out
        .trim()
        .split('\n')
        .filter((l) => !l.startsWith('#')),
    ).toEqual([
      'deploy ALL=(root) NOPASSWD: /usr/bin/systemctl reload php8.3-fpm',
      'deploy ALL=(root) NOPASSWD: /usr/bin/systemctl reload nginx',
    ]);
  });

  it('fails loudly on a missing value', () => {
    expect(() => render('cron/scheduler.hbs', { baseDirectory: '/var/www/x' })).toThrow();
  });
});
