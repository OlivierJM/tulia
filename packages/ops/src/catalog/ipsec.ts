/**
 * Optional IPsec module (Part G.8): a strongSwan IKEv2 tunnel to a partner (CBE for Sekela), driven by
 * the profile's `tunnels` list. Not used in the Sekela migration. The PSK is read from Keelson secrets
 * in memory and only reaches the server inside the script payload.
 */
import { z } from 'zod';
import { render } from '../templates';
import { runScript } from './remote';
import { results } from './results';
import { type AnyOperation, defineOperation, type OpContext } from './types';

const ipv4 = z.ipv4();
const tunnelInput = z.object({
  name: z.string().regex(/^[a-z0-9-]+$/),
  peer: ipv4,
  /** Our IKE identity; defaults to the server's public (static) IP. */
  identity: z
    .string()
    .regex(/^[A-Za-z0-9.@:-]+$/)
    .optional(),
  innerAddress: z.string().regex(/^\d+\.\d+\.\d+\.\d+\/32$/),
  remoteHosts: z.array(ipv4).min(1),
  pskSecret: z.string().regex(/^[A-Za-z0-9_.-]+$/),
  hostMappings: z
    .array(z.object({ host: z.string().regex(/^[A-Za-z0-9.-]+$/), ip: ipv4 }))
    .default([]),
  enabled: z.boolean().default(false),
});

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const hostsBlock = (maps: { host: string; ip: string }[]) =>
  maps.map((m) => `${m.ip} ${m.host}`).join('\n');
const peerRule = (peer: string) => ({
  protocol: 'udp' as const,
  ports: [500, 4500],
  cidr: `${peer}/32`,
});

async function lightsailFor(ctx: OpContext) {
  const s = ctx.server;
  if (!s?.instanceName || !s.region) return null;
  return { ls: await ctx.lightsail(), region: s.region, instance: s.instanceName };
}

export const CONFIGURE_IPSEC = defineOperation({
  id: 'CONFIGURE_IPSEC',
  title: 'Configure the IPsec tunnel',
  description:
    'Installs strongswan and strongswan-starter, writes the IKEv2 connection to /etc/ipsec.conf and the pre-shared key to /etc/ipsec.secrets (600), adds exactly one SNAT rule per remote host (persisted, no duplicates), a managed /etc/hosts block, and opens UDP 500/4500 in the Lightsail firewall for the peer only. Brings the tunnel up only when the profile enables it.',
  tier: 'additive',
  kind: 'local',
  input: tunnelInput,
  output: z.object({ snatRules: z.number(), firewall: z.boolean() }),
  timeoutMs: 900_000,
  allowedPaths: ['/etc/ipsec.conf', '/etc/ipsec.secrets', '/etc/hosts', '/etc/iptables'],
  privilege: 'root',
  rollback: 'DISABLE_IPSEC',
  idempotencyKey: (i, s) => `ipsec:${s?.id}:${i.name}`,
  execute: async (i, ctx) => {
    const server = ctx.server;
    if (!server) throw new Error('CONFIGURE_IPSEC needs a server.');
    const identity = i.identity ?? server.publicIp ?? server.host;
    const psk = await ctx.secret(i.pskSecret);
    if (/["\n]/.test(psk))
      throw new Error(`The secret ${i.pskSecret} contains a quote or a newline.`);
    const conf = render('ipsec/conn.conf.hbs', {
      name: i.name,
      identity,
      innerAddress: i.innerAddress,
      peer: i.peer,
      remoteSubnets: i.remoteHosts.map((h) => `${h}/32`).join(','),
      auto: i.enabled ? 'start' : 'add',
    });
    const r = await runScript(
      ctx,
      server,
      'ipsec.sh',
      [
        'configure',
        i.name,
        b64(conf),
        i.innerAddress,
        i.remoteHosts.join(','),
        b64(hostsBlock(i.hostMappings)),
        i.enabled ? '1' : '0',
      ],
      { stdin: `${identity} ${i.peer} : PSK "${psk}"`, timeoutMs: 900_000 },
    );
    const changes = [...r.changes];
    const fw = await lightsailFor(ctx);
    if (fw) {
      await fw.ls.openPortsFor(fw.region, fw.instance, peerRule(i.peer));
      changes.push(`Opened UDP 500 and 4500 in the Lightsail firewall for ${i.peer} only`);
    } else {
      ctx.log(
        'Not a Lightsail instance: open UDP 500 and 4500 for the peer in its firewall by hand.',
      );
    }
    return {
      output: { snatRules: Number(r.results.snat_rules ?? 0), firewall: Boolean(fw) },
      changes,
    };
  },
});

export const CHECK_IPSEC = defineOperation({
  id: 'CHECK_IPSEC',
  title: 'Check the IPsec tunnel',
  description:
    'Checks the IKE and child SAs, that each mapped host name resolves to its address, and TCP reachability of each remote host. Fails only when the tunnel is enabled. Reads only.',
  tier: 'read',
  kind: 'ssh',
  script: 'ipsec.sh',
  input: tunnelInput
    .pick({ name: true, remoteHosts: true, hostMappings: true, enabled: true })
    .extend({
      port: z.number().int().min(1).max(65535).default(443),
    }),
  output: z.object({ healthy: z.boolean(), checks: z.record(z.string(), z.boolean()) }),
  timeoutMs: 120_000,
  allowedPaths: [],
  privilege: 'root',
  idempotencyKey: (i, s) => `ipsec-check:${s?.id}:${i.name}`,
  args: (i) => [
    'check',
    i.name,
    i.remoteHosts.join(','),
    b64(i.hostMappings.map((m) => `${m.host} ${m.ip}`).join('\n')),
    String(i.port),
    i.enabled ? '1' : '0',
  ],
  parse: (stdout) => {
    const r = results(stdout);
    return {
      healthy: r.healthy === '1',
      checks: Object.fromEntries(
        Object.entries(r)
          .filter(([k]) => k.startsWith('check_'))
          .map(([k, v]) => [k.slice(6), v === '1']),
      ),
    };
  },
});

export const DISABLE_IPSEC = defineOperation({
  id: 'DISABLE_IPSEC',
  title: 'Disable the IPsec tunnel',
  description:
    "Takes the tunnel down and removes everything CONFIGURE_IPSEC added: the connection, the pre-shared key, the SNAT rules, the /etc/hosts block and the peer's firewall rule. strongSwan stays installed.",
  tier: 'additive',
  kind: 'local',
  input: tunnelInput.pick({ name: true, peer: true }),
  output: z.object({ snatRules: z.number() }),
  timeoutMs: 300_000,
  allowedPaths: ['/etc/ipsec.conf', '/etc/ipsec.secrets', '/etc/hosts', '/etc/iptables'],
  privilege: 'root',
  rollback: 'CONFIGURE_IPSEC',
  idempotencyKey: (i, s) => `ipsec-disable:${s?.id}:${i.name}`,
  execute: async (i, ctx) => {
    const server = ctx.server;
    if (!server) throw new Error('DISABLE_IPSEC needs a server.');
    const r = await runScript(ctx, server, 'ipsec.sh', ['disable', i.name]);
    const changes = [...r.changes];
    const fw = await lightsailFor(ctx);
    if (fw) {
      await fw.ls.closePortsFor(fw.region, fw.instance, peerRule(i.peer));
      changes.push(`Closed UDP 500 and 4500 for ${i.peer} in the Lightsail firewall`);
    }
    return { output: { snatRules: Number(r.results.snat_rules ?? 0) }, changes };
  },
});

export const ipsecOperations: AnyOperation[] = [CONFIGURE_IPSEC, CHECK_IPSEC, DISABLE_IPSEC];
