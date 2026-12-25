// Outgoing email over SMTP (SMTP_URL). Without it, emails are written to the
// log instead (for development and servers without mail), and features that
// depend on mail being delivered stay off. SMTP_URL=memory: keeps them in
// `outbox` only (tests).

import { Inject, Injectable, Logger } from '@nestjs/common';
import { createTransport, type Transporter } from 'nodemailer';
import { CONFIG, type Config } from '../config.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

@Injectable()
export class MailService {
  private readonly log = new Logger('mail');
  private transport?: Transporter;
  private transportFor = '';
  /** The last few emails, newest last (tests read them). */
  readonly outbox: Mail[] = [];

  constructor(@Inject(CONFIG) private readonly cfg: Config) {}

  /** Mail actually goes out (or, in tests, is pretended to). */
  get enabled() {
    return !!this.cfg.smtpUrl;
  }

  /** The service's public address. */
  get site() {
    return this.cfg.publicUrl;
  }

  /** A link into the web app. Tokens go in the #fragment, which browsers never send to servers. */
  link(path: string, token: string) {
    return `${this.cfg.publicUrl}${path}#t=${token}`;
  }

  async send(mail: Mail) {
    this.outbox.push(mail);
    if (this.outbox.length > 50) this.outbox.shift();
    const url = this.cfg.smtpUrl;
    if (url === 'memory:') return;
    if (!url) {
      this.log.log(`not sent (no SMTP_URL) to ${mail.to}: ${mail.subject}\n${mail.text}`);
      return;
    }
    if (!this.transport || this.transportFor !== url) {
      this.transport = createTransport(url);
      this.transportFor = url;
    }
    await this.transport.sendMail({ from: this.cfg.mailFrom, ...mail });
  }

  /** Send without making the caller wait or fail; delivery problems are logged. */
  sendLater(mail: Mail) {
    this.send(mail).catch((e) => this.log.warn(`to ${mail.to} (${mail.subject}): ${e}`));
  }
}
