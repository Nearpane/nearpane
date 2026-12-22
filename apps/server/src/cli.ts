// Operator commands, run where the service runs (same DATABASE_URL):
//
//   node dist/cli.js plans                                 the plans and their limits (enforced with PLAN_LIMITS=on)
//   node dist/cli.js workspaces <email>                    an account's workspaces, with plans
//   node dist/cli.js set-plan <workspace-id|email> <plan>  (an email: that account's personal workspace)
//
// A plan set here stays until it's set again; one an owner picked under the
// free offer ends with it (PLANS_FREE_UNTIL).

import { PrismaPg } from '@prisma/adapter-pg';
import { loadConfig } from './config.js';
import { PrismaClient } from './generated/prisma/client.js';
import { isPlan, PLAN_IDS, PLANS, currentPlan } from './plans/plans.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GB = 1024 ** 3;

function usage(): never {
  console.error('usage: cli.js plans | workspaces <email> | set-plan <workspace-id|email> <plan>');
  process.exit(2);
}

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'plans') {
  for (const id of PLAN_IDS) {
    const l = PLANS[id].limits;
    console.log(
      `${id.padEnd(6)} ${l.devices} desktops, ${l.members} people, ${l.sharesPerDevice} share links per desktop, relay ${l.relay ? `${(l.relayBytesPerMonth ?? 0) / GB} GB/month` : 'no'}`,
    );
  }
  if (!loadConfig().planLimits) console.log('Not enforced: this server runs without PLAN_LIMITS=on.');
  process.exit(0);
}
if (!cmd || (cmd === 'workspaces' && args.length !== 1) || (cmd === 'set-plan' && args.length !== 2)) usage();

const cfg = loadConfig();
if (!cfg.databaseUrl) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: cfg.databaseUrl }) });

try {
  if (cmd === 'workspaces') {
    const ms = await db.membership.findMany({
      where: { user: { email: args[0].toLowerCase() } },
      select: { role: true, workspace: { select: { id: true, name: true, personal: true, plan: true, planOffer: true, _count: { select: { devices: true, members: true } } } } },
    });
    if (!ms.length) console.log('no such account, or no workspaces');
    for (const { role, workspace: w } of ms) {
      console.log(`${w.id}  ${currentPlan(w, cfg.plansFreeUntil).padEnd(6)} ${w.personal ? '(personal)' : w.name}  ${role}, ${w._count.devices} desktops, ${w._count.members} people${w.planOffer ? ` (${w.plan} under the free offer, until ${cfg.plansFreeUntil || 'it was turned off'})` : ''}`);
    }
  } else if (cmd === 'set-plan') {
    const [target, plan] = args;
    if (!isPlan(plan)) {
      console.error(`plan must be one of: ${PLAN_IDS.join(', ')}`);
      process.exit(2);
    }
    const w = UUID_RE.test(target)
      ? await db.workspace.findUnique({ where: { id: target }, select: { id: true, name: true, plan: true, planOffer: true } })
      : await db.workspace.findFirst({
          where: { personal: true, members: { some: { user: { email: target.toLowerCase() } } } },
          select: { id: true, name: true, plan: true, planOffer: true },
        });
    if (!w) {
      console.error('no such workspace');
      process.exit(1);
    }
    await db.workspace.update({ where: { id: w.id }, data: { plan, planOffer: false } });
    console.log(`${w.name} (${w.id}): ${currentPlan(w, cfg.plansFreeUntil)} -> ${plan}`);
  } else usage();
} finally {
  await db.$disconnect();
}
