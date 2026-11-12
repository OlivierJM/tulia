import sodium from 'libsodium-wrappers';
import { describe, expect, it } from 'vitest';
import { FakeGitHub, sealForGitHub } from './github';
import { FakeLightsail } from './lightsail';
import { FakeNotifier, MultiNotifier, SlackNotifier } from './notifier';

describe('FakeLightsail', () => {
  const base = {
    region: 'eu-central-1',
    availabilityZone: 'eu-central-1a',
    blueprintId: 'nginx',
    bundleId: 'small_3_0',
    privateIp: null,
    state: 'running' as const,
    username: 'ubuntu',
    ramGb: 2,
    cpuCount: 2,
    diskGb: 60,
    tags: {},
    openPorts: [22, 80, 443],
  };

  it('moves a static IP between instances only after detaching', async () => {
    const fake = new FakeLightsail().seed(
      [
        { ...base, name: 'source', publicIp: '35.158.230.232', staticIpName: 'sekela-staging-ip' },
        { ...base, name: 'target', publicIp: '3.120.0.5', staticIpName: null },
      ],
      [{ name: 'sekela-staging-ip', ipAddress: '35.158.230.232', attachedTo: 'source' }],
    );
    await expect(
      fake.attachStaticIp('eu-central-1', 'sekela-staging-ip', 'target'),
    ).rejects.toThrow(/detach/);
    await fake.detachStaticIp('eu-central-1', 'sekela-staging-ip');
    const ip = await fake.attachStaticIp('eu-central-1', 'sekela-staging-ip', 'target');
    expect(ip.attachedTo).toBe('target');
    expect((await fake.getInstance('eu-central-1', 'target'))?.publicIp).toBe('35.158.230.232');
    expect((await fake.getInstance('eu-central-1', 'source'))?.staticIpName).toBeNull();
  });

  it('creates instances and sets the firewall', async () => {
    const fake = new FakeLightsail();
    const inst = await fake.createInstance('eu-central-1', {
      name: 'sekela-staging',
      availabilityZone: 'eu-central-1a',
      blueprintId: 'nginx',
      bundleId: 'small_3_0',
      tags: { keelson: 'true' },
    });
    expect(inst.state).toBe('running');
    await fake.setFirewall('eu-central-1', 'sekela-staging', [443, 22, 80]);
    expect((await fake.getInstance('eu-central-1', 'sekela-staging'))?.openPorts).toEqual([
      22, 80, 443,
    ]);
  });
});

describe('FakeGitHub', () => {
  it('runs succeed or fail on command and disabled workflows cannot be dispatched', async () => {
    const gh = new FakeGitHub();
    gh.addRepo('Support-Education/sekela_backend', ['staging.yml', 'deploy-rehearsal.yml']);
    const ok = await gh.dispatchWorkflow(
      'Support-Education/sekela_backend',
      'deploy-rehearsal.yml',
      'main',
    );
    await new Promise((r) => setTimeout(r, 5));
    expect((await gh.getRun('Support-Education/sekela_backend', ok.id)).conclusion).toBe('success');
    gh.nextOutcome = 'failure';
    const bad = await gh.dispatchWorkflow(
      'Support-Education/sekela_backend',
      'deploy-rehearsal.yml',
      'main',
    );
    await new Promise((r) => setTimeout(r, 5));
    expect((await gh.getRun('Support-Education/sekela_backend', bad.id)).conclusion).toBe(
      'failure',
    );
    await gh.setWorkflowEnabled('Support-Education/sekela_backend', 'staging.yml', false);
    await expect(
      gh.dispatchWorkflow('Support-Education/sekela_backend', 'staging.yml', 'main'),
    ).rejects.toThrow(/disabled/);
  });

  it('seals secrets so only the repo key can open them', async () => {
    await sodium.ready;
    const kp = sodium.crypto_box_keypair();
    const sealed = await sealForGitHub(
      sodium.to_base64(kp.publicKey, sodium.base64_variants.ORIGINAL),
      'known_hosts line',
    );
    const opened = sodium.crypto_box_seal_open(
      sodium.from_base64(sealed, sodium.base64_variants.ORIGINAL),
      kp.publicKey,
      kp.privateKey,
    );
    expect(sodium.to_string(opened)).toBe('known_hosts line');
  });
});

describe('notifiers', () => {
  it('posts to Slack and keeps going when one channel fails', async () => {
    const calls: string[] = [];
    const slack = new SlackNotifier('https://hooks.slack.invalid/x', (async (
      _url: string,
      init: RequestInit,
    ) => {
      calls.push(String(init.body));
      return new Response('ok', { status: 200 });
    }) as typeof fetch);
    const broken = new SlackNotifier(
      'https://hooks.slack.invalid/y',
      (async () => new Response('', { status: 500 })) as unknown as typeof fetch,
    );
    const fake = new FakeNotifier();
    await new MultiNotifier([slack, broken, fake]).send({
      event: 'run.failed',
      title: 'Run failed',
      body: 'x',
    });
    expect(calls[0]).toContain('Run failed');
    expect(fake.sent).toHaveLength(1);
  });
});
