// Emails owners before the plans they picked for nothing end
// (PLANS_FREE_UNTIL): REMIND_DAYS before, one email per person for all their
// workspaces. Needs outgoing mail; without SMTP_URL nothing is sent or marked
// as sent, so turning mail on later still sends the reminder that is due.

import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { CONFIG, type Config } from '../config.js';
import { MailService } from '../mail/mail.service.js';
import { mailLang, mails } from '../mail/templates.js';
import { PrismaService } from '../prisma.service.js';
import { currentPlan, daysLeft, PLANS, reminderDue } from './plans.js';

const EVERY_MS = 6 * 3600_000;
/** Give up on a pass after this many failures in a row: the mail server is down, not one address wrong. */
const MAX_FAILURES = 5;

/** The mail server refuses this address for good (5xx to RCPT TO): trying again won't help. */
const refused = (e: unknown) => {
  const { command, responseCode } = e as { command?: string; responseCode?: number };
  return command === 'RCPT TO' && (responseCode ?? 0) >= 500;
};

@Injectable()
export class PlanReminderService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('plan-reminder');
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly db: PrismaService,
    private readonly mail: MailService,
    @Inject(CONFIG) private readonly cfg: Config,
  ) {}

  onModuleInit() {
    const run = () => this.run().catch((e) => this.log.warn(`reminders: ${e}`));
    void run();
    this.timer = setInterval(run, EVERY_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** Send the reminder that is due to everyone who hasn't had it. Returns how many were sent. */
  async run(now = Date.now()): Promise<number> {
    const until = this.cfg.plansFreeUntil;
    const due = this.cfg.planLimits && this.mail.enabled ? reminderDue(until, now) : null;
    if (!due) return 0;
    // The date is part of it, so a later date gets reminders of its own.
    const mark = `${until}/${due}`;
    const onOffer = { role: 'owner', workspace: { planOffer: true, plan: { not: 'free' } } };
    const users = await this.db.user.findMany({
      where: { memberships: { some: onOffer }, OR: [{ planReminded: null }, { planReminded: { not: mark } }] },
      select: {
        id: true,
        email: true,
        lang: true,
        planReminded: true,
        memberships: { where: onOffer, select: { workspace: { select: { name: true, personal: true, plan: true, planOffer: true } } } },
      },
    });

    let sent = 0;
    let failures = 0;
    for (const u of users) {
      // Marked first, and only by one: during an update two instances run.
      const mine = await this.db.user.updateMany({ where: { id: u.id, planReminded: u.planReminded }, data: { planReminded: mark } });
      if (!mine.count) continue;
      try {
        const workspaces = u.memberships.map(({ workspace: w }) => ({ name: w.personal ? null : w.name, plan: PLANS[currentPlan(w, until, now)].name }));
        await this.mail.send({ to: u.email, ...mails.planEnds(mailLang(u.lang), this.mail.site, { until, left: daysLeft(until, now) ?? 0, workspaces, free: PLANS.free.limits }) });
        sent++;
        failures = 0;
      } catch (e) {
        this.log.warn(`to ${u.email}: ${e}`);
        if (refused(e)) continue;
        await this.db.user.updateMany({ where: { id: u.id, planReminded: mark }, data: { planReminded: u.planReminded } });
        if (++failures >= MAX_FAILURES) break;
      }
    }
    if (sent) this.log.log(`${sent} reminders sent (${mark})`);
    return sent;
  }
}
