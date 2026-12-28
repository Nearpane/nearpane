// The pricing page: /pricing/, /zh/pricing/ and /ru/pricing/, on a hosted
// build only. The same header, footer and illustrations as the blog.
//
// The numbers are the hosted plans' limits (apps/server/src/plans/plans.ts)
// and prices; the landing page's pricing section (src/pages/Landing.tsx,
// 'pr.*') shows them too. Keep the three in step. What the FAQ says about
// cancelling, refunds and moving to a lower plan follows legal/terms.md and
// legal/refunds.md.

import type { Scene } from './art.ts';
import { OFFER_END, offerDay, planLink } from '../src/lib/offer.ts';
import { helpPath, type Lang, picture, REPO, ru2 } from './shared.ts';

type PlanId = 'free' | 'pro' | 'team';
const PLANS: Record<PlanId, { price: number; desktops: number; people: number; shares: number; relayGb: number }> = {
  free: { price: 0, desktops: 2, people: 3, shares: 3, relayGb: 0 },
  pro: { price: 4, desktops: 10, people: 5, shares: 20, relayGb: 20 },
  team: { price: 16, desktops: 50, people: 50, shares: 50, relayGb: 100 },
};
const IDS: PlanId[] = ['free', 'pro', 'team'];
const ART: Record<PlanId | 'self', Scene> = { free: 'free', pro: 'pro', team: 'crew', self: 'selfhost' };

const UI = {
  en: {
    title: 'Tabdoor pricing: free, Pro and Team',
    description: 'Tabdoor is free for 2 desktops. Pro is $4 a month and Team $16 a month for the whole team, with more desktops, people and a relay. Or host it yourself, free.',
    kick: 'Pricing', kicker: 'No price per seat', h1a: 'Free to start,', h1b: 'pay as you grow.',
    lede: 'One price for a workspace, however many of you use it. Every plan has the whole product; you pay for more desktops, more people and the relay.',
    month: '/ month', forever: 'forever', whole: 'for the whole team', agpl: 'AGPLv3', recommended: 'Recommended',
    name: { free: 'Free', pro: 'Pro', team: 'Team', self: 'Self-hosted' },
    who: {
      free: 'For your own server or two.',
      pro: 'For more machines, and networks that block direct connections.',
      team: 'For a team that shares its servers.',
      self: 'For running the whole service yourself.',
    },
    desktops: (n: number) => `Up to ${n} desktops`, people: (n: number) => `Teams of up to ${n} people`,
    shares: (n: number) => `${n} share links per desktop`, relay: (n: number) => `Relay: ${n} GB a month`, direct: 'Direct connections',
    self: ['No limits on desktops or people', 'Your servers, your relay, your rules', 'Read the code, change the code'],
    cta: { free: 'Sign up free', pro: 'Get Pro', team: 'Get Team', self: 'View on GitHub' }, selfPrice: 'Free',
    fine: 'Prices in US dollars, billed monthly; cancel any time. Paddle.com handles payments as our reseller and adds sales tax or VAT where it applies.',
    compareA: 'Side by side', compareB: 'What you get on each plan.', scroll: 'Plans compared',
    yes: 'Included', no: 'Not included', unlimited: 'Unlimited', own: 'Your own',
    rows: {
      size: 'How much', desktops: 'Desktops', people: 'People in a team', shares: 'Live share links per desktop', relay: 'Relay traffic', relayN: (n: number) => `${n} GB a month`,
      every: 'On every plan', e2e: 'End-to-end encryption', ports: 'No open ports, no client to install', io: 'Clipboard and file transfer', watch: 'Several people on one desktop', roles: 'Teams, roles and activity log', updates: 'Automatic agent updates',
    },
    faqA: 'Questions', faqB: 'about paying.', faqMore: 'Something else?', faqHelp: 'Go to the help center',
    offer: 'Pro and Team are free until {date}. No card needed.', offerTag: 'Free for now', offerFaq: ['Is Pro or Team really free right now?', 'Yes, until {date}. Sign up, choose Pro or Team, and it’s on at once: no card, nothing to pay. After that day your workspace goes back to the Free plan unless you subscribe. Nothing is charged by itself, and nothing you have is deleted.'],
    faq: [
      ['Is that per person?', 'No. A plan belongs to a workspace, which is either your personal one or a team, and the price is the same however many people are in it. Pro covers teams of up to 5, Team up to 50.'],
      ['What is the relay, and do I need it?', 'Usually your browser and your server connect directly, and nothing passes through us. Some networks block that. The relay is the way around: it carries the connection, still end-to-end encrypted, so it can’t see your screen. If the Free plan connects for you, you don’t need it.'],
      ['What if the relay traffic runs out?', 'New sessions in that workspace go back to direct connections only until the next calendar month. There is no bill for going over.'],
      ['What happens if I move to a smaller plan?', 'Everything you have stays: desktops, people and share links over the new limits aren’t removed. You just can’t add more until you are under them.'],
      ['Can I cancel, or get my money back?', 'You can cancel any time and keep the plan until the end of the month you paid for. Within 14 days of your first payment you get it back in full, no reason needed. See the <a href="/legal/refunds/">refund policy</a>.'],
      ['Can I really run it myself for free?', `Yes. The whole service is open source under AGPLv3, teams included, and a server you run has no plan limits. The <a href="${REPO}">repository</a> has Docker Compose, Kubernetes and a single install script.`],
    ],
    finalA: 'Two desktops,', finalB: 'free for good.', start: 'Sign up free →', github: 'View on GitHub',
  },
  zh: {
    title: 'Tabdoor 价格：免费版、Pro 和 Team',
    description: 'Tabdoor 免费版支持 2 台桌面。Pro 每月 $4，Team 整个团队每月 $16，桌面更多、成员更多，还带中继。也可以自己部署，完全免费。',
    kick: '价格', kicker: '不按人头收费', h1a: '免费开始，', h1b: '按需升级。',
    lede: '价格按工作区算，里面有多少人都一样。每个套餐的功能都是完整的，付费买的是更多桌面、更多成员和中继流量。',
    month: '/ 月', forever: '永久', whole: '整个团队', agpl: 'AGPLv3', recommended: '推荐',
    name: { free: '免费版', pro: 'Pro', team: 'Team', self: '自部署' },
    who: {
      free: '适合自己的一两台服务器。',
      pro: '机器更多，或者所在网络无法直连。',
      team: '适合共用服务器的团队。',
      self: '整套服务都由你自己运行。',
    },
    desktops: (n: number) => `最多 ${n} 台桌面`, people: (n: number) => `团队最多 ${n} 人`,
    shares: (n: number) => `每台桌面 ${n} 个分享链接`, relay: (n: number) => `中继：每月 ${n} GB`, direct: '直接连接',
    self: ['桌面和人数都不设上限', '服务器和中继都是你自己的', '代码随便看，随便改'],
    cta: { free: '免费注册', pro: '升级 Pro', team: '升级 Team', self: '在 GitHub 上查看' }, selfPrice: '免费',
    fine: '以美元计价，按月计费，随时可以取消。付款由我们的经销商 Paddle.com 处理，并按当地规定加收销售税或增值税。',
    compareA: '放在一起比', compareB: '每个套餐里有什么。', scroll: '套餐对比',
    yes: '包含', no: '不包含', unlimited: '不限', own: '自备',
    rows: {
      size: '用量', desktops: '桌面', people: '团队人数', shares: '每台桌面的有效分享链接', relay: '中继流量', relayN: (n: number) => `每月 ${n} GB`,
      every: '每个套餐都有', e2e: '端到端加密', ports: '不开端口，不装客户端', io: '剪贴板和文件传输', watch: '多人同看一台桌面', roles: '团队、角色和动态记录', updates: 'agent 自动更新',
    },
    faqA: '关于付费的', faqB: '几个问题。', faqMore: '还有别的问题？', faqHelp: '去帮助中心看看',
    offer: '{date}（含当天）前，Pro 和 Team 都可以免费使用，不用绑卡。', offerTag: '限时免费', offerFaq: ['Pro 和 Team 现在真的免费吗？', '是的，免费到 {date}（含当天）。注册后选择 Pro 或 Team，马上生效，不用绑卡，也不用付款。到期后如果没有订阅，工作区会回到免费版。不会自动扣费，已有的内容也不会删除。'],
    faq: [
      ['是按人数收费吗？', '不是。套餐属于一个工作区，也就是你的个人工作区或某个团队，里面有几个人价格都一样。Pro 的团队最多 5 人，Team 最多 50 人。'],
      ['中继是什么，我需要吗？', '通常你的浏览器和服务器会直接相连，数据不经过我们。但有些网络会拦住直连，这时可以走中继：由它转发连接，全程仍然端到端加密，它看不到你的画面。如果免费版已经能连上，就用不着它。'],
      ['中继流量用完了怎么办？', '这个工作区的新会话会恢复为只走直连，到下个自然月再重新计算。超出部分不会另外收费。'],
      ['换到更低的套餐会怎样？', '已有的都会保留：超出新上限的桌面、成员和分享链接不会被删掉，只是在降到上限以内之前不能再新增。'],
      ['可以取消或退款吗？', '随时可以取消，已付费的当月仍可继续使用。首次付款后 14 天内可以全额退款，不需要理由。详见<a href="/legal/refunds/">退款政策</a>。'],
      ['真的可以免费自己部署吗？', `可以。整套服务以 AGPLv3 开源，团队功能也在内，自己运行的服务器没有套餐限制。<a href="${REPO}">代码仓库</a>里有 Docker Compose、Kubernetes 和一键安装脚本三种方式。`],
    ],
    finalA: '两台桌面，', finalB: '一直免费。', start: '免费注册 →', github: '在 GitHub 上查看',
  },
  ru: {
    title: 'Цены Tabdoor: Free, Pro и Team',
    description: 'Tabdoor бесплатен для 2 рабочих столов. Pro стоит $4 в месяц, Team — $16 в месяц за всю команду: больше рабочих столов, людей и ретранслятор. Или разверните у себя бесплатно.',
    kick: 'Цены', kicker: 'Без платы за каждого', h1a: 'Начните бесплатно,', h1b: 'платите по мере роста.',
    lede: 'Одна цена за рабочее пространство, сколько бы людей в нём ни было. На каждом тарифе доступны все функции; платите вы за число рабочих столов, людей и ретранслятор.',
    month: '/ мес.', forever: 'навсегда', whole: 'за всю команду', agpl: 'AGPLv3', recommended: 'Рекомендуем',
    name: { free: 'Free', pro: 'Pro', team: 'Team', self: 'Свой сервер' },
    who: {
      free: 'Для одного-двух своих серверов.',
      pro: 'Когда машин больше или сеть блокирует прямые соединения.',
      team: 'Для команды с общими серверами.',
      self: 'Весь сервис под вашим управлением.',
    },
    desktops: (n: number) => `До ${n} рабочих столов`, people: (n: number) => `Команды до ${n} человек`,
    shares: (n: number) => (n === 3 ? '3 гостевые ссылки на рабочий стол' : `${n} гостевых ссылок на рабочий стол`), relay: (n: number) => `Ретранслятор: ${n} ГБ в месяц`, direct: 'Прямые соединения',
    self: ['Без ограничений на рабочие столы и людей', 'Свои серверы и свой ретранслятор', 'Читайте код, меняйте код'],
    cta: { free: 'Зарегистрироваться', pro: 'Перейти на Pro', team: 'Перейти на Team', self: 'Открыть на GitHub' }, selfPrice: 'Бесплатно',
    fine: 'Цены в долларах США, оплата помесячно, отменить можно в любой момент. Платежи принимает наш реселлер Paddle.com; он добавляет налог с продаж или НДС, где это требуется.',
    compareA: 'Все тарифы рядом', compareB: 'Что входит в каждый.', scroll: 'Сравнение тарифов',
    yes: 'Входит', no: 'Не входит', unlimited: 'Без ограничений', own: 'Свой',
    rows: {
      size: 'Объём', desktops: 'Рабочие столы', people: 'Людей в команде', shares: 'Гостевых ссылок на рабочий стол', relay: 'Трафик ретранслятора', relayN: (n: number) => `${n} ГБ в месяц`,
      every: 'На каждом тарифе', e2e: 'Сквозное шифрование', ports: 'Без открытых портов и клиента', io: 'Буфер обмена и передача файлов', watch: 'Несколько человек на одном столе', roles: 'Команды, роли и журнал', updates: 'Автообновление агента',
    },
    faqA: 'Вопросы', faqB: 'об оплате.', faqMore: 'Другой вопрос?', faqHelp: 'Откройте справочный центр',
    offer: 'До {date} включительно Pro и Team бесплатны. Карта не нужна.', offerTag: 'Пока бесплатно', offerFaq: ['Pro и Team сейчас правда бесплатны?', 'Да, до {date} включительно. Зарегистрируйтесь и выберите Pro или Team: тариф включится сразу, без карты и оплаты. Потом пространство вернётся на Free, если вы не оформите подписку. Автоматических списаний нет, и ничего из вашего не удаляется.'],
    faq: [
      ['Это цена за человека?', 'Нет. Тариф относится к рабочему пространству, личному или командному, и цена не зависит от числа людей в нём. В Pro команда до 5 человек, в Team — до 50.'],
      ['Что такое ретранслятор и нужен ли он мне?', 'Обычно браузер и сервер соединяются напрямую, и через нас ничего не проходит. Некоторые сети это блокируют. Тогда соединение идёт через ретранслятор, по-прежнему со сквозным шифрованием: ваш экран ему не виден. Если на тарифе Free всё подключается, он вам не нужен.'],
      ['Что будет, когда трафик ретранслятора закончится?', 'До следующего календарного месяца новые сеансы в этом пространстве будут подключаться только напрямую. Доплаты за превышение нет.'],
      ['Что будет при переходе на меньший тариф?', 'Всё останется: рабочие столы, люди и ссылки сверх новых лимитов не удаляются. Просто нельзя добавить новые, пока вы не уложитесь в лимит.'],
      ['Можно ли отменить подписку или вернуть деньги?', 'Отменить можно в любой момент, тариф действует до конца оплаченного месяца. В течение 14 дней после первого платежа мы вернём его полностью без объяснения причин. Подробнее в <a href="/legal/refunds/">правилах возврата</a>.'],
      ['Правда можно бесплатно развернуть у себя?', `Да. Весь сервис открыт под AGPLv3, включая команды, и на вашем сервере нет тарифных ограничений. В <a href="${REPO}">репозитории</a> есть Docker Compose, Kubernetes и единый установочный скрипт.`],
    ],
    finalA: 'Два рабочих стола', finalB: 'бесплатно навсегда.', start: 'Зарегистрироваться →', github: 'Открыть на GitHub',
  },
} as const;

export const pricingMeta = (lang: Lang) => ({ title: UI[lang].title, description: UI[lang].description });

export function pricingBody(lang: Lang) {
  const ui = UI[lang];
  const s = (text: string) => (lang === 'ru' ? ru2(text) : text);
  // Gone from the page once the offer is over, also from a build made before that.
  const offer = Date.now() < OFFER_END;
  const day = offerDay({ en: 'en', zh: 'zh-CN', ru: 'ru' }[lang]);
  const dated = (text: string) => s(text.replace('{date}', day));
  const list = (items: string[]) => `<ul>${items.map((i) => `<li>${s(i)}</li>`).join('')}</ul>`;

  const card = (id: PlanId) => {
    const p = PLANS[id];
    const hot = id === 'pro';
    const note = [p.price > 0 && ui.month, id === 'free' && ui.forever, id === 'team' && ui.whole].filter(Boolean).join(' · ');
    return `<div class="card plan${hot ? ' hot' : ''}">${picture(ART[id], 'card', hot ? ui.recommended : '')}<div class="text">
<h2 class="h">${ui.name[id]}</h2><p>${s(ui.who[id])}</p>
<div class="price"><b class="h">$${p.price}</b>${p.price && offer ? `<em class="offer">${ui.offerTag}</em>` : ''}<span>${note}</span></div>
${list([ui.desktops(p.desktops), ui.people(p.people), ui.shares(p.shares), p.relayGb ? ui.relay(p.relayGb) : ui.direct])}
<a class="btn${hot ? ' go' : ''}" href="${p.price ? planLink(id) : '/signup'}">${ui.cta[id]}</a></div></div>`;
  };
  const self = `<div class="card plan">${picture(ART.self, 'card')}<div class="text">
<h2 class="h">${ui.name.self}</h2><p>${s(ui.who.self)}</p>
<div class="price"><b class="h${ui.selfPrice.length > 6 ? ' long' : ''}">${ui.selfPrice}</b><span>${ui.agpl}</span></div>
${list([...ui.self])}
<a class="btn" href="${REPO}">${ui.cta.self}</a></div></div>`;

  const r = ui.rows;
  const yes = `<i class="yes" role="img" aria-label="${ui.yes}">✓</i>`;
  const no = `<i class="no" role="img" aria-label="${ui.no}">–</i>`;
  const row = (label: string, cells: string[]) => `<tr><th scope="row">${s(label)}</th>${cells.map((c, i) => `<td${i === 1 ? ' class="hot"' : ''}>${c}</td>`).join('')}</tr>`;
  const group = (label: string) => `<tr class="group"><th scope="rowgroup" colspan="5">${label}</th></tr>`;
  const count = (label: string, k: 'desktops' | 'people' | 'shares') => row(label, [...IDS.map((id) => String(PLANS[id][k])), ui.unlimited]);
  const table = `<table><thead><tr><td></td>${[...IDS, 'self' as const].map((id) => `<th scope="col"${id === 'pro' ? ' class="hot"' : ''}>${ui.name[id]}</th>`).join('')}</tr></thead>
<tbody>${group(r.size)}${count(r.desktops, 'desktops')}${count(r.people, 'people')}${count(r.shares, 'shares')}${row(r.relay, [...IDS.map((id) => (PLANS[id].relayGb ? r.relayN(PLANS[id].relayGb) : no)), ui.own])}</tbody>
<tbody>${group(r.every)}${[r.e2e, r.ports, r.io, r.watch, r.roles, r.updates].map((l) => row(l, [yes, yes, yes, yes])).join('')}</tbody></table>`;

  return `<main class="index pricing">
<section class="wrap split">
  <div>
    <span class="kick"><span class="tag yellow">${ui.kick}</span>${ui.kicker}</span>
    <h1 class="h">${s(ui.h1a)}<br><span class="hl">${s(ui.h1b)}</span></h1>
    <p class="lede">${s(ui.lede)}</p>
  </div>
  ${picture('pricing', 'lead')}
</section>
${offer ? `<div class="wrap offer"><p>${dated(ui.offer)}</p></div>` : ''}
<section class="wrap plans">
${IDS.map(card).join('\n')}
${self}
</section>
<p class="wrap fine">${s(ui.fine)}</p>
<section class="wrap block">
  <h2 class="h big">${s(ui.compareA)}<br><span class="hl">${s(ui.compareB)}</span></h2>
  <div class="card compare" tabindex="0" role="region" aria-label="${ui.scroll}">${table}</div>
</section>
<section class="wrap block faq">
  <div><h2 class="h big">${s(ui.faqA)}<br>${s(ui.faqB)}</h2><p>${ui.faqMore} <a href="${helpPath(lang)}">${ui.faqHelp}</a></p></div>
  <div>${offer ? `<details class="offer"><summary>${s(ui.offerFaq[0])}</summary><p>${dated(ui.offerFaq[1])}</p></details>` : ''}${ui.faq.map(([q, a], i) => `<details${i ? '' : ' open'}><summary>${s(q)}</summary><p>${lang === 'ru' ? a.split(/(<[^>]+>)/).map((x, j) => (j % 2 ? x : ru2(x))).join('') : a}</p></details>`).join('')}</div>
</section>
<section class="wrap">
  <div class="final"><span class="ring" aria-hidden="true"></span><h2 class="h">${s(ui.finalA)}<br>${s(ui.finalB)}</h2><div><a class="btn ink big" href="/signup">${ui.start}</a><a class="btn outline big" href="${REPO}">${ui.github}</a></div></div>
</section>
</main>${offer ? `<script>if(Date.now()>=${OFFER_END})document.querySelectorAll('.offer').forEach((e)=>e.remove())</script>` : ''}`;
}
