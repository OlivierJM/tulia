import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupOwner, startTestApp, type TestApp, TestClient } from './testing';

const APP = '<!doctype html><title>app</title>';
const LANDING = '<!doctype html><title>landing</title>';

let t: TestApp;
beforeAll(async () => {
  const webDir = mkdtempSync(join(tmpdir(), 'tulia-web-'));
  writeFileSync(join(webDir, 'index.html'), APP);
  writeFileSync(join(webDir, 'landing.html'), LANDING);
  t = await startTestApp({ TULIA_WEB_DIR: webDir });
});
afterAll(async () => {
  await t?.stop();
});

describe('the page at /', () => {
  it('is the app before setup, so the wizard can take over', async () => {
    const res = await new TestClient(t.app).get('/');
    expect(res.status).toBe(200);
    expect(res.raw.body).toBe(APP);
  });

  let owner: TestClient;
  it('is the app for a signed-in member', async () => {
    owner = await setupOwner(t);
    const res = await owner.get('/');
    expect(res.raw.body).toBe(APP);
    expect(res.raw.headers.vary).toContain('cookie');
  });

  it('is the landing page for a signed-out visitor', async () => {
    const res = await new TestClient(t.app).get('/');
    expect(res.status).toBe(200);
    expect(res.raw.headers['content-type']).toContain('text/html');
    expect(res.raw.body).toBe(LANDING);
  });

  it('is the landing page for a stale session cookie', async () => {
    const stale = new TestClient(t.app);
    stale.cookie = 'tulia_session=not-a-real-session';
    expect((await stale.get('/')).raw.body).toBe(LANDING);
  });

  it('leaves the other app routes to the app, signed in or not', async () => {
    expect((await new TestClient(t.app).get('/login')).raw.body).toBe(APP);
    expect((await new TestClient(t.app).get('/servers')).raw.body).toBe(APP);
    expect((await owner.get('/servers')).raw.body).toBe(APP);
  });
});
