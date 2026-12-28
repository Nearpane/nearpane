// What every email says, in the dashboard's three languages, and how it looks.
// One description (Parts) makes both the HTML and the plain-text version.
//
// Mail programs are not browsers: tables for layout, every style inline, no
// SVG, web fonts or images (many block images until asked, and one loaded from
// our server would tell us who opened the email).

export const MAIL_LANGS = ['en', 'zh', 'ru'] as const;
export type MailLang = (typeof MAIL_LANGS)[number];
export const isMailLang = (v: unknown): v is MailLang => typeof v === 'string' && (MAIL_LANGS as readonly string[]).includes(v);
/** English unless it's one we have. */
export const mailLang = (v: unknown): MailLang => (isMailLang(v) ? v : 'en');

export interface Content {
  subject: string;
  text: string;
  html: string;
}

interface Parts {
  subject: string;
  /** Shown after the subject in the inbox. */
  preview: string;
  title: string;
  body: string[];
  /** Label and value, one per row. */
  facts?: [string, string][];
  /** What the facts are followed by. */
  after?: string[];
  points?: string[];
  button?: { label: string; url: string };
  /** Small print under the button. */
  note: string;
}

const COMMON = {
  en: { tag: 'en', copy: 'If the button doesn’t work, copy this link into your browser:', footer: 'Your computers and servers, in a browser tab.' },
  zh: { tag: 'zh-CN', copy: '如果按钮打不开，请把这个链接复制到浏览器：', footer: '在浏览器中像本地一样使用您的电脑。' },
  ru: { tag: 'ru', copy: 'Если кнопка не работает, скопируйте ссылку в браузер:', footer: 'Удалённый компьютер в браузере: всё плавно, будто вы сидите прямо за ним.' },
} as const;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'PingFang SC','Microsoft YaHei',Arial,sans-serif";

function html(lang: MailLang, m: Parts, site: string) {
  const c = COMMON[lang];
  const p = (s: string, style = '') => `<p style="margin:0 0 16px;font-size:16px;line-height:1.6;color:#0b0b0c;${style}">${esc(s)}</p>`;
  const facts = m.facts?.length
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 20px;background:#f6f6f2;border-radius:12px;">${m.facts
        .map(
          ([k, v], i) =>
            `<tr><td style="padding:12px 16px;font-size:15px;line-height:1.4;color:#0b0b0c;word-break:break-word;${i ? 'border-top:1px solid #e8e8e3;' : ''}">${esc(k)}</td><td align="right" style="padding:12px 16px;font-size:15px;line-height:1.4;font-weight:700;color:#0b0b0c;${i ? 'border-top:1px solid #e8e8e3;' : ''}">${esc(v)}</td></tr>`,
        )
        .join('')}</table>`
    : '';
  const points = m.points?.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:0 0 12px;">${m.points
        .map((x) => `<tr><td valign="top" style="padding:0 10px 10px 0;font-size:16px;line-height:1.6;color:#0b0b0c;">•</td><td style="padding:0 0 10px;font-size:16px;line-height:1.6;color:#0b0b0c;">${esc(x)}</td></tr>`)
        .join('')}</table>`
    : '';
  const button = m.button
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 24px;"><tr><td bgcolor="#ffd400" style="background:#ffd400;border-radius:12px;"><a href="${esc(m.button.url)}" style="display:inline-block;padding:14px 26px;font-size:16px;line-height:1.2;font-weight:700;color:#0b0b0c;text-decoration:none;border-radius:12px;">${esc(m.button.label)}</a></td></tr></table>`
    : '';
  const small = 'margin:0;font-size:13px;line-height:1.6;color:#5d5d63;';
  const copy = m.button ? `<p style="${small}padding-top:12px;">${esc(c.copy)}<br><a href="${esc(m.button.url)}" style="color:#5d5d63;word-break:break-all;">${esc(m.button.url)}</a></p>` : '';
  return `<!DOCTYPE html>
<html lang="${c.tag}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light"><title>${esc(m.subject)}</title></head>
<body style="margin:0;padding:0;background:#f6f6f2;font-family:${FONT};">
<div style="display:none;max-height:0;overflow:hidden;">${esc(m.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#f6f6f2" style="background:#f6f6f2;"><tr><td align="center" style="padding:32px 14px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;text-align:left;">
<tr><td style="padding:0 4px 20px;"><a href="${esc(site)}" style="text-decoration:none;color:#0b0b0c;"><table role="presentation" cellpadding="0" cellspacing="0"><tr><td width="32" height="32" align="center" valign="middle" bgcolor="#ffd400" style="width:32px;height:32px;background:#ffd400;border-radius:8px;font-size:22px;line-height:30px;font-weight:900;color:#0b0b0c;">›</td><td style="padding-left:10px;font-size:22px;line-height:32px;font-weight:900;font-style:italic;letter-spacing:-0.5px;color:#0b0b0c;">Tabdoor</td></tr></table></a></td></tr>
<tr><td bgcolor="#ffffff" style="background:#ffffff;border:1px solid #e8e8e3;border-radius:18px;padding:32px 28px;">
<h1 style="margin:0 0 16px;font-size:25px;line-height:1.3;font-weight:800;color:#0b0b0c;">${esc(m.title)}</h1>
${m.body.map((x) => p(x)).join('\n')}${facts}${(m.after ?? []).map((x) => p(x)).join('\n')}${points}${button}
<div style="border-top:1px solid #e8e8e3;padding-top:18px;"><p style="${small}">${esc(m.note)}</p>${copy}</div>
</td></tr>
<tr><td style="padding:20px 6px 0;font-size:13px;line-height:1.6;color:#5d5d63;">${esc(c.footer)}<br><a href="${esc(site)}" style="color:#5d5d63;">${esc(site.replace(/^https?:\/\//, ''))}</a></td></tr>
</table>
</td></tr></table>
</body></html>
`;
}

function text(m: Parts) {
  const blocks = [
    ...m.body,
    m.facts?.map(([k, v]) => `- ${k}: ${v}`).join('\n'),
    ...(m.after ?? []),
    m.points?.map((x) => `- ${x}`).join('\n'),
    m.button && `${m.button.label}:\n${m.button.url}`,
    m.note,
  ];
  return blocks.filter(Boolean).join('\n\n');
}

function build(lang: MailLang, in3: Record<MailLang, Parts>, site: string): Content {
  const m = in3[lang];
  return { subject: m.subject, text: text(m), html: html(lang, m, site) };
}

/** `site`: the service's public address. */
export const mails = {
  /** Prove that this address is yours. */
  verify: (lang: MailLang, site: string, d: { url: string; hours: number }) =>
    build(
      lang,
      {
        en: {
          subject: 'Confirm your email for Tabdoor',
          preview: 'One click and your address is confirmed.',
          title: 'Confirm your email',
          body: ['Confirm that this is the email address of your Tabdoor account. After that you can join teams you’re invited to.'],
          button: { label: 'Confirm email', url: d.url },
          note: `The link works for ${d.hours} hours. If you didn’t create a Tabdoor account, ignore this email.`,
        },
        zh: {
          subject: '确认您的 Tabdoor 邮箱',
          preview: '点一下，邮箱就确认好了。',
          title: '确认您的邮箱',
          body: ['请确认这是您 Tabdoor 账户的邮箱。确认后，您就可以接受团队邀请了。'],
          button: { label: '确认邮箱', url: d.url },
          note: `链接 ${d.hours} 小时内有效。如果您没有注册过 Tabdoor，忽略这封邮件即可。`,
        },
        ru: {
          subject: 'Подтвердите адрес почты для Tabdoor',
          preview: 'Один щелчок, и адрес подтверждён.',
          title: 'Подтвердите адрес почты',
          body: ['Подтвердите, что это адрес вашего аккаунта Tabdoor. После этого вы сможете принимать приглашения в команды.'],
          button: { label: 'Подтвердить адрес', url: d.url },
          note: `Ссылка действует ${d.hours} ч. Если вы не создавали аккаунт Tabdoor, просто проигнорируйте это письмо.`,
        },
      },
      site,
    ),

  reset: (lang: MailLang, site: string, d: { url: string; minutes: number }) =>
    build(
      lang,
      {
        en: {
          subject: 'Reset your Tabdoor password',
          preview: `The link works for ${d.minutes} minutes.`,
          title: 'Choose a new password',
          body: ['Someone asked to reset the password of your Tabdoor account. If that was you, choose a new one here.'],
          button: { label: 'Choose a new password', url: d.url },
          note: `The link works for ${d.minutes} minutes and only once. If it wasn’t you, ignore this email; your password stays as it is.`,
        },
        zh: {
          subject: '重置您的 Tabdoor 密码',
          preview: `链接 ${d.minutes} 分钟内有效。`,
          title: '设置新密码',
          body: ['有人申请重置您 Tabdoor 账户的密码。如果是您本人，请点下面的按钮设置新密码。'],
          button: { label: '设置新密码', url: d.url },
          note: `链接 ${d.minutes} 分钟内有效，只能使用一次。如果不是您本人操作，忽略这封邮件即可，密码不会改变。`,
        },
        ru: {
          subject: 'Сброс пароля Tabdoor',
          preview: `Ссылка действует ${d.minutes} мин.`,
          title: 'Задайте новый пароль',
          body: ['Кто-то запросил сброс пароля вашего аккаунта Tabdoor. Если это были вы, задайте новый пароль.'],
          button: { label: 'Задать новый пароль', url: d.url },
          note: `Ссылка действует ${d.minutes} мин., и воспользоваться ею можно только один раз. Если это были не вы, проигнорируйте письмо: пароль останется прежним.`,
        },
      },
      site,
    ),

  passwordChanged: (lang: MailLang, site: string) => {
    const url = `${site}/forgot-password`;
    return build(
      lang,
      {
        en: {
          subject: 'Your Tabdoor password was changed',
          preview: 'Every browser was signed out.',
          title: 'Your password was changed',
          body: ['The password of your Tabdoor account was just reset with a link sent to this address, and every browser was signed out.', 'If that was you, there’s nothing to do. If not, reset it again right away.'],
          button: { label: 'It wasn’t me: reset it', url },
          note: 'You get this email whenever your password is reset.',
        },
        zh: {
          subject: '您的 Tabdoor 密码已更改',
          preview: '所有浏览器都已退出登录。',
          title: '您的密码已更改',
          body: ['有人刚刚通过发到这个邮箱的链接重置了您 Tabdoor 账户的密码，所有浏览器都已退出登录。', '如果不是您本人，请立即重新设置密码。'],
          button: { label: '不是我，重新设置', url },
          note: '每次重置密码，您都会收到这封邮件。',
        },
        ru: {
          subject: 'Пароль Tabdoor изменён',
          preview: 'Во всех браузерах выполнен выход.',
          title: 'Ваш пароль изменён',
          body: ['Пароль вашего аккаунта Tabdoor только что сбросили по ссылке, отправленной на этот адрес. Во всех браузерах выполнен выход.', 'Если это были вы, ничего делать не нужно. Если нет, сразу сбросьте пароль ещё раз.'],
          button: { label: 'Это не я: сбросить пароль', url },
          note: 'Это письмо приходит при каждом сбросе пароля.',
        },
      },
      site,
    );
  },

  /** To the old address. */
  emailChanged: (lang: MailLang, site: string, d: { from: string; to: string }) =>
    build(
      lang,
      {
        en: {
          subject: 'Your Tabdoor email address was changed',
          preview: `It is now ${d.to}.`,
          title: 'Your email address was changed',
          body: ['The email address of your Tabdoor account was changed. From now on, emails go to the new one.'],
          facts: [['Before', d.from], ['Now', d.to]],
          note: 'If that wasn’t you, contact the person who runs this Tabdoor service right away.',
        },
        zh: {
          subject: '您的 Tabdoor 邮箱已更换',
          preview: `现在是 ${d.to}。`,
          title: '您的邮箱已更换',
          body: ['您 Tabdoor 账户的邮箱已经更换，以后的邮件会发到新邮箱。'],
          facts: [['原邮箱', d.from], ['新邮箱', d.to]],
          note: '如果不是您本人操作，请马上联系这个 Tabdoor 服务的管理员。',
        },
        ru: {
          subject: 'Адрес почты Tabdoor изменён',
          preview: `Теперь это ${d.to}.`,
          title: 'Ваш адрес почты изменён',
          body: ['Адрес почты вашего аккаунта Tabdoor изменён. Теперь письма будут приходить на новый.'],
          facts: [['Был', d.from], ['Стал', d.to]],
          note: 'Если это были не вы, сразу свяжитесь с администратором этого сервиса Tabdoor.',
        },
      },
      site,
    ),

  /** The free offer ends (plans/plan-reminder.service.ts). until: YYYY-MM-DD; left: days until that day; name null: the personal workspace. */
  planEnds: (
    lang: MailLang,
    site: string,
    d: { until: string; left: number; workspaces: { name: string | null; plan: string }[]; free: { devices: number | null; members: number | null; sharesPerDevice: number | null } },
  ) => {
    const day = new Date(`${d.until}T00:00:00Z`).toLocaleDateString(COMMON[lang].tag, { dateStyle: 'long', timeZone: 'UTC' });
    const f = d.free;
    const facts = (personal: string) => d.workspaces.map((w): [string, string] => [w.name ?? personal, w.plan]);
    const url = `${site}/account`;
    return build(
      lang,
      {
        en: {
          subject: `Your free Tabdoor plan ends on ${day}`,
          preview: 'Nothing is charged, and nothing you have is deleted.',
          title: d.left > 1 ? `Your free plan ends in ${d.left} days` : d.left ? 'Your free plan ends tomorrow' : 'Your free plan ends today',
          body: [`Pro and Team are free until the end of ${day} (UTC). You have:`],
          facts: facts('Your personal workspace'),
          after: ['After that day, a workspace without a subscription is on the Free plan again. You are not charged, and nothing you have is deleted. What changes:'],
          points: [
            `You can add more only while you are under the Free plan’s limits: ${f.devices} desktops, ${f.members} people in a team and ${f.sharesPerDevice} share links per desktop.`,
            'The relay is not included, so networks that block direct connections may not connect.',
          ],
          button: { label: 'See your plan', url },
          note: 'You get this email because you own these workspaces on Tabdoor.',
        },
        zh: {
          subject: `您的 Tabdoor 免费套餐将于${day}到期`,
          preview: '不会扣费，已有的内容也不会删除。',
          title: d.left > 1 ? `免费套餐还有 ${d.left} 天到期` : d.left ? '免费套餐明天到期' : '免费套餐今天到期',
          body: [`Pro 和 Team 免费到 ${day}（含当天，UTC 时间）。您目前有：`],
          facts: facts('您的个人工作区'),
          after: ['到期后，没有订阅的工作区会回到免费版。不会扣费，已有的内容也不会删除。变化是：'],
          points: [`用量在免费版上限以内时才能再新增：${f.devices} 台桌面、团队 ${f.members} 人、每台桌面 ${f.sharesPerDevice} 个分享链接。`, '不再包含中继，无法直连的网络可能会连不上。'],
          button: { label: '查看我的套餐', url },
          note: '您收到这封邮件，是因为您是这些 Tabdoor 工作区的所有者。',
        },
        ru: {
          subject: `Бесплатный тариф Tabdoor действует до ${day}`,
          preview: 'Мы ничего не спишем, а все ваши данные останутся на месте.',
          title: d.left > 1 ? `До конца бесплатного тарифа: ${d.left} дн.` : d.left ? 'Бесплатный тариф заканчивается завтра' : 'Бесплатный тариф заканчивается сегодня',
          body: [`Pro и Team бесплатны до ${day} включительно (UTC). У вас:`],
          facts: facts('Ваше личное рабочее пространство'),
          after: ['После этого дня рабочее пространство без подписки вернётся на тариф Free. Мы ничего не спишем, а все ваши данные останутся на месте. Что изменится:'],
          points: [
            `Добавлять новое можно, только пока вы в пределах тарифа Free. Рабочих столов: ${f.devices}, людей в команде: ${f.members}, гостевых ссылок на рабочий стол: ${f.sharesPerDevice}.`,
            'Ретранслятор в этот тариф не входит, поэтому в сетях, которые блокируют прямые соединения, подключиться может не получиться.',
          ],
          button: { label: 'Посмотреть тариф', url },
          note: 'Вы получили это письмо, потому что вы владелец этих рабочих пространств Tabdoor.',
        },
      },
      site,
    );
  },
};
