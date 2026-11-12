import { auditEvents, secrets, sshKeys } from '@keelson/db';
import { generateEd25519 } from '@keelson/ops';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupOwner, startTestApp, type TestApp, TestClient } from './testing';

let t: TestApp;
let owner: TestClient;
const key = generateEd25519('ci');
const SECRET_VALUE = 'psk-value-that-must-never-leak-123';
const responses: string[] = [];

beforeAll(async () => {
  t = await startTestApp();
  owner = await setupOwner(t);
  const original = owner.request.bind(owner);
  owner.request = async (opts) => {
    const res = await original(opts);
    responses.push(res.raw.body);
    return res;
  };
});
afterAll(async () => {
  await t?.stop();
});

describe('fleet registry', () => {
  let keyId: string;
  let serverId: string;

  it('stores SSH keys encrypted and returns only public parts', async () => {
    const res = await owner.post('/api/v1/ssh-keys', {
      name: 'lightsail-default',
      privateKey: key.privateKey,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.fingerprint).toMatch(/^SHA256:/);
    expect(res.body).not.toHaveProperty('privateKey');
    keyId = res.body.id;
    const [row] = await t.ctx.db.select().from(sshKeys);
    expect(row!.privateKeyEnc).not.toContain('PRIVATE KEY');
    expect(await t.ctx.vault.decrypt(row!.privateKeyEnc)).toBe(key.privateKey);
  });

  it('rejects an invalid key with a helpful message', async () => {
    const res = await owner.post('/api/v1/ssh-keys', { name: 'bad', privateKey: 'x'.repeat(80) });
    expect(res.status).toBe(400);
    expect(res.body.error.message).toMatch(/OpenSSH private key/);
  });

  it('creates, lists, updates and deletes servers', async () => {
    const created = await owner.post('/api/v1/servers', {
      name: 'sekela-staging-bitnami',
      host: '35.158.230.232',
      sshUser: 'bitnami',
      sshKeyId: keyId,
      region: 'eu-central-1',
      tags: ['sekela', 'staging'],
    });
    expect(created.status).toBe(201);
    expect(created.body.hostKeyPinnedAt).toBeNull();
    expect(created.body.status).toBe('unknown');
    serverId = created.body.id;

    const dup = await owner.post('/api/v1/servers', {
      name: 'sekela-staging-bitnami',
      host: '1.2.3.4',
    });
    expect(dup.status).toBe(409);

    const list = await owner.get('/api/v1/servers?tag=staging');
    expect(list.body.items).toHaveLength(1);
    expect((await owner.get('/api/v1/servers?q=nothing-matches')).body.items).toHaveLength(0);

    const patched = await owner.patch(`/api/v1/servers/${serverId}`, { tags: ['sekela'] });
    expect(patched.body.tags).toEqual(['sekela']);

    expect((await owner.delete(`/api/v1/ssh-keys/${keyId}`)).status).toBe(409);
  });

  it('validates input', async () => {
    const res = await owner.post('/api/v1/servers', { name: 'Bad Name!', host: 'a b' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('validation_failed');
  });

  it('enforces roles', async () => {
    const added = await owner.post('/api/v1/members', {
      name: 'Ann Approver',
      email: 'approver@example.test',
      role: 'approver',
      password: 'approver password 123',
    });
    expect(added.status).toBe(201);
    const approver = new TestClient(t.app);
    await approver.post('/api/v1/auth/login', {
      email: 'approver@example.test',
      password: 'approver password 123',
    });
    expect((await approver.get('/api/v1/servers')).status).toBe(200);
    const denied = await approver.post('/api/v1/servers', { name: 'nope', host: '10.0.0.1' });
    expect(denied.status).toBe(403);
    expect((await approver.get('/api/v1/audit-events.csv')).status).toBe(403);
  });

  it('keeps the last owner', async () => {
    const members = await owner.get('/api/v1/members');
    const me = members.body.items.find((m: { role: string }) => m.role === 'owner');
    const res = await owner.patch(`/api/v1/members/${me.id}`, { role: 'operator' });
    expect(res.status).toBe(400);
  });

  it('accepts secret values but only returns names', async () => {
    const res = await owner.request({
      method: 'PUT',
      url: '/api/v1/secrets',
      payload: { name: 'cbe-staging-psk', value: SECRET_VALUE },
    });
    expect(res.status).toBe(200);
    expect(res.body.version).toBe(1);
    const again = await owner.request({
      method: 'PUT',
      url: '/api/v1/secrets',
      payload: { name: 'cbe-staging-psk', value: `${SECRET_VALUE}-2` },
    });
    expect(again.body.version).toBe(2);
    const [row] = await t.ctx.db.select().from(secrets);
    expect(row!.valueEnc).not.toContain(SECRET_VALUE);
    expect((await owner.get('/api/v1/secrets')).body.items[0]).not.toHaveProperty('value');
  });

  it('records an audit event for every mutation, paginates and exports CSV', async () => {
    const actions = (await t.ctx.db.select().from(auditEvents)).map((e) => e.action);
    for (const a of [
      'ssh_key.created',
      'server.created',
      'server.updated',
      'member.added',
      'secret.created',
      'secret.rotated',
    ]) {
      expect(actions).toContain(a);
    }
    const first = await owner.get('/api/v1/audit-events?limit=3');
    expect(first.body.items).toHaveLength(3);
    expect(first.body.nextCursor).toBeTruthy();
    const second = await owner.get(`/api/v1/audit-events?limit=3&cursor=${first.body.nextCursor}`);
    expect(second.body.items[0].id).not.toBe(first.body.items[0].id);
    const csv = await owner.get('/api/v1/audit-events.csv');
    expect(csv.raw.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.raw.body.split('\n')[0]).toContain('"action"');
  });

  it('never returns secret material in any API response', () => {
    const all = responses.join('\n');
    expect(all).not.toContain(SECRET_VALUE);
    expect(all).not.toContain('PRIVATE KEY');
    expect(all).not.toContain(key.privateKey.split('\n')[1]!);
  });
});
