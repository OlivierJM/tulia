/**
 * Notifications (Part E.8): Slack incoming webhook and SMTP email. `FakeNotifier` records messages.
 */
import nodemailer, { type Transporter } from 'nodemailer';

export const notificationEvents = [
  'approval.requested',
  'run.failed',
  'rehearsal.result',
  'cutover.started',
  'cutover.finished',
  'cutover.rolled_back',
  'policy.non_compliant',
] as const;
export type NotificationEvent = (typeof notificationEvents)[number];

export interface Notification {
  event: NotificationEvent;
  title: string;
  body: string;
  link?: string;
  severity?: 'info' | 'warning' | 'critical';
}

export interface Notifier {
  readonly channel: string;
  send(n: Notification): Promise<void>;
}

export class FakeNotifier implements Notifier {
  readonly channel = 'fake';
  readonly sent: Notification[] = [];
  async send(n: Notification) {
    this.sent.push(n);
  }
}

export class SlackNotifier implements Notifier {
  readonly channel = 'slack';
  constructor(
    private readonly webhookUrl: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}
  async send(n: Notification) {
    const icon =
      n.severity === 'critical'
        ? ':red_circle:'
        : n.severity === 'warning'
          ? ':large_orange_circle:'
          : ':large_blue_circle:';
    const res = await this.fetchImpl(this.webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        text: `${icon} *${n.title}*\n${n.body}${n.link ? `\n<${n.link}|Open in Keelson>` : ''}`,
      }),
    });
    if (!res.ok) throw new Error(`Slack webhook answered ${res.status}`);
  }
}

export class EmailNotifier implements Notifier {
  readonly channel = 'email';
  private readonly transport: Transporter;
  constructor(
    smtpUrl: string,
    private readonly from: string,
    private readonly to: string[],
  ) {
    this.transport = nodemailer.createTransport(smtpUrl);
  }
  async send(n: Notification) {
    if (this.to.length === 0) return;
    await this.transport.sendMail({
      from: this.from,
      to: this.to.join(', '),
      subject: `[Keelson] ${n.title}`,
      text: `${n.body}${n.link ? `\n\n${n.link}` : ''}`,
    });
  }
}

/** Sends to every configured channel; one failing channel does not stop the others. */
export class MultiNotifier implements Notifier {
  readonly channel = 'multi';
  constructor(private readonly notifiers: Notifier[]) {}
  async send(n: Notification) {
    const results = await Promise.allSettled(this.notifiers.map((x) => x.send(n)));
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length === this.notifiers.length && failed.length > 0) {
      throw (failed[0] as PromiseRejectedResult).reason;
    }
  }
}
