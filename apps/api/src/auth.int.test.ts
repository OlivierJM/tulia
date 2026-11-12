import { auditEvents } from '@keelson/db';
import { Secret, TOTP } from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { issueSetupToken } from './services/setup-token';
import { OWNER, startTestApp, type TestApp, TestClient } from './testing';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(async () => {
  await t?.stop();
});

describe('first-run setup and auth', () => {
  it('reports that setup is needed', async () => {
    const res = await new TestClient(t.app).get('/api/v1/setup/status');
    expect(res.status).toBe(200);
    expect(res.body.needsSetup).toBe(true);
  });

  it('rejects a wrong setup token', async () => {
    await issueSetupToken(t.dataDir);
    const res = await new TestClient(t.app).post('/api/v1/setup', {
      token: 'not-the-right-token',
      ...OWNER,
    });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('invalid_setup_token');
  });

  let owner: TestClient;
  it('creates the workspace and owner with the setup token', async () => {
    const token = await issueSetupToken(t.dataDir);
    owner = new TestClient(t.app);
    const res = await owner.post('/api/v1/setup', { token, ...OWNER });
    expect(res.status).toBe(201);
    expect(res.body.role).toBe('owner');
    expect(res.body.workspace.name).toBe('Sekela');
    const cookie = res.raw.cookies.find((c) => c.name === 'keelson_session');
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('Lax');
    expect(JSON.stringify(res.body)).not.toContain(OWNER.password);
  });

  it('refuses a second setup', async () => {
    const token = await issueSetupToken(t.dataDir);
    const res = await new TestClient(t.app).post('/api/v1/setup', { token, ...OWNER });
    expect(res.status).toBe(409);
  });

  it('returns the session and rejects mutations without the CSRF header', async () => {
    expect((await owner.get('/api/v1/auth/session')).status).toBe(200);
    const csrf = owner.csrf;
    owner.csrf = undefined;
    const res = await owner.post('/api/v1/auth/totp/enroll');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('csrf_failed');
    owner.csrf = csrf;
  });

  it('requires a session', async () => {
    const res = await new TestClient(t.app).get('/api/v1/auth/session');
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('unauthorized');
  });

  it('rejects a wrong password and accepts the right one', async () => {
    const c = new TestClient(t.app);
    expect(
      (await c.post('/api/v1/auth/login', { email: OWNER.email, password: 'wrong password!!' }))
        .status,
    ).toBe(401);
    const ok = await c.post('/api/v1/auth/login', {
      email: OWNER.email.toUpperCase(),
      password: OWNER.password,
    });
    expect(ok.status).toBe(200);
    expect((await c.get('/api/v1/auth/session')).status).toBe(200);
    await c.post('/api/v1/auth/logout');
    expect((await c.get('/api/v1/auth/session')).status).toBe(401);
  });

  it('enrolls TOTP and then requires it at login', async () => {
    const enroll = await owner.post('/api/v1/auth/totp/enroll');
    expect(enroll.status).toBe(200);
    const totp = new TOTP({ secret: Secret.fromBase32(enroll.body.secret) });
    expect((await owner.post('/api/v1/auth/totp/verify', { code: '000000' })).status).toBe(400);
    expect((await owner.post('/api/v1/auth/totp/verify', { code: totp.generate() })).status).toBe(
      204,
    );

    const c = new TestClient(t.app);
    const needCode = await c.post('/api/v1/auth/login', {
      email: OWNER.email,
      password: OWNER.password,
    });
    expect(needCode.status).toBe(401);
    expect(needCode.body.error.code).toBe('totp_required');
    const ok = await c.post('/api/v1/auth/login', {
      email: OWNER.email,
      password: OWNER.password,
      totp: totp.generate(),
    });
    expect(ok.status).toBe(200);
    expect(ok.body.user.totpEnabled).toBe(true);
  });

  it('rate-limits repeated login attempts', async () => {
    const c = new TestClient(t.app);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push(
        (
          await c.post('/api/v1/auth/login', {
            email: 'nobody@example.test',
            password: 'nope-nope-nope',
          })
        ).status,
      );
    }
    expect(statuses).toContain(429);
  });

  it('records audit events and never stores the password', async () => {
    const events = await t.ctx.db.select().from(auditEvents);
    const actions = events.map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'workspace.created',
        'auth.login',
        'auth.login_failed',
        'auth.totp_enabled',
      ]),
    );
    expect(JSON.stringify(events)).not.toContain(OWNER.password);
  });
});
