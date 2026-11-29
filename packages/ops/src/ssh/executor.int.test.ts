import type { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type SshContainer, startSshContainer } from '../testing';
import { SshExecutor, type Target, withPayload } from './executor';

let box: SshContainer;
let target: Target;
const executor = new SshExecutor();

beforeAll(async () => {
  box = await startSshContainer('ubuntu-target');
  const key = await executor.scanHostKey(box.host, box.port);
  target = {
    host: box.host,
    port: box.port,
    username: box.user,
    privateKey: box.privateKey,
    hostKeyFingerprint: key.fingerprint,
  };
});
afterAll(async () => {
  await box?.stop();
});

describe('SshExecutor against a real sshd', () => {
  it('scans the host key and matches ssh-keygen', async () => {
    const key = await executor.scanHostKey(box.host, box.port);
    const { output } = await box.sh('ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub');
    expect(key.keyType).toBe('ssh-ed25519');
    expect(output).toContain(key.fingerprint);
  });

  it('runs a script with hostile positional arguments verbatim', async () => {
    const res = await executor.exec(target, {
      script: 'printf "%s|" "$@"; printf "\\n"; whoami',
      args: ['$(touch /tmp/pwned)', "a'b", '; id'],
      timeoutMs: 20_000,
      sudo: false,
    });
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("$(touch /tmp/pwned)|a'b|; id|");
    expect((await box.sh('test -e /tmp/pwned && echo yes || echo no')).output.trim()).toBe('no');
  });

  it('passes a payload and runs with sudo', async () => {
    const res = await executor.exec(target, {
      script: 'printf "%s" "$TULIA_PAYLOAD_B64" | base64 -d; echo; id -u',
      args: [],
      stdin: 'hello payload',
      timeoutMs: 20_000,
      sudo: true,
    });
    expect(res.stdout).toBe('hello payload\n0\n');
    expect(withPayload('x', undefined)).toBe('x');
  });

  it('refuses a server whose key does not match the pin', async () => {
    await expect(
      executor.exec(
        { ...target, hostKeyFingerprint: 'SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' },
        { script: 'true', args: [], timeoutMs: 5000, sudo: false },
      ),
    ).rejects.toThrow(/mismatch|refused|verification/i);
  });

  it('refuses an unpinned server', async () => {
    await expect(
      executor.exec(
        { ...target, hostKeyFingerprint: '' },
        { script: 'true', args: [], timeoutMs: 5000, sudo: false },
      ),
    ).rejects.toThrow(/not confirmed/);
  });

  it('times out', async () => {
    await expect(
      executor.exec(target, { script: 'sleep 10', args: [], timeoutMs: 1000, sudo: false }),
    ).rejects.toThrow(/Timed out/);
  });

  it('waits for a slow reader instead of holding the file in memory', async () => {
    await box.sh('head -c 33554432 /dev/zero > /tmp/tulia-big.bin');
    const stream = await executor.readFile(target, '/tmp/tulia-big.bin');
    await new Promise((r) => setTimeout(r, 1500));
    const { writableLength } = stream as PassThrough;
    expect(stream.readableLength + writableLength).toBeLessThan(4 * 1024 * 1024);
    let bytes = 0;
    for await (const c of stream) bytes += (c as Buffer).length;
    expect(bytes).toBe(33_554_432);
  });

  it('fails a read whose remote command is killed, and stops it when the reader leaves', async () => {
    const cut = await executor.readFile(target, '/tmp/tulia-big.bin');
    await box.sh('pkill -9 -f "tail -c [+]1" || true');
    await expect(
      (async () => {
        for await (const _ of cut);
      })(),
    ).rejects.toThrow(/Reading .* failed/);
    const left = await executor.readFile(target, '/tmp/tulia-big.bin');
    left.destroy();
    await new Promise((r) => setTimeout(r, 1500));
    expect((await box.sh('pgrep -f "tail -c [+]1" || echo none')).output.trim()).toBe('none');
  });

  it('streams files in and out', async () => {
    const { Readable } = await import('node:stream');
    await executor.writeFile(
      target,
      '/tmp/tulia-test.txt',
      Readable.from([Buffer.from('line one\n')]),
      { mode: '600' },
    );
    await executor.writeFile(
      target,
      '/tmp/tulia-test.txt',
      Readable.from([Buffer.from('line two\n')]),
      { append: true },
    );
    const stream = await executor.readFile(target, '/tmp/tulia-test.txt', { offset: 5 });
    let text = '';
    for await (const c of stream) text += c.toString();
    expect(text).toBe('one\nline two\n');
    expect((await box.sh('stat -c %a /tmp/tulia-test.txt')).output.trim()).toBe('600');
  });
});
