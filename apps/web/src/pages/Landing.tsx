import { type RefObject, useEffect, useRef, useState } from 'react';
import { OFFER_END, offerDay, planLink } from '@/lib/offer';
import { Link } from 'react-router';
import { fmt, LANG_LABEL, LANG_TAG, LANGS, type Translate, useLang } from '@/lib/i18n';
import { blogPage, helpPage, pricingPage } from '@/lib/pages';
import './landing.css';

// The public landing page, shown at / to anyone not logged in. Light, rounded
// panels and one safety yellow, like the app; a dark band for the pointer race.

const REPO = 'https://github.com/Nearpane/nearpane';
// Served by the API (server: updates/install-script.ts), on whatever domain this is.
const INSTALL = `curl -fsSL ${location.origin}/install.sh | sudo bash`;
// The hosted plans' limits (apps/server/src/plans/plans.ts) appear in the
// 'pr.free.*', 'pr.pro.*' and 'pr.team.*' texts below, and on the pricing page
// (blog/pricing.ts): keep them in step.
// The landing page, and so the prices and the links to the legal pages, is
// only in a hosted build (src/lib/hosted.ts).

const EN = {
  'nav.features': 'Features', 'nav.speed': 'Speed', 'nav.pricing': 'Pricing', 'nav.help': 'Help', 'nav.blog': 'Blog',
  'auth.login': 'Log in', 'auth.signup': 'Sign up',
  'hero.badge': 'Beta', 'hero.kicker': 'Open source · Free plan',
  'hero.t1': 'Your Linux server,', 'hero.t2': 'in a browser tab.',
  'hero.lede': 'A full desktop for your server, over WebRTC. No ports to open, no VPN, no client to install, and end-to-end encrypted, so even our servers never see your screen.',
  'cta.start': 'Start in one command', 'cta.gh': 'View on GitHub',
  'p.port': 'No open ports', 'p.e2e': 'End-to-end encrypted', 'p.net': 'Fast on bad links',
  'mock.direct': 'Direct', 'mock.conn': 'Connection', 'mock.fps': 'Frame rate', 'mock.codec': 'Encoder', 'mock.hw': 'H.264 · hardware', 'mock.rtt': 'Round trip',
  'pil.kicker': 'Three things it gets right', 'pil.t1': 'Nothing exposed. Nothing seen.', 'pil.t2': 'Still fast.',
  'pil.side': 'One agent on your server. Use the desktop yourself, let an agent drive it while you watch, or share it with your team.',
  'port.t': 'Your firewall stays shut', 'port.d': 'The agent only dials out. No 5900, no 3389, no SSH tunnel, no security-group change.',
  'e2e.t': "We can't see your screen", 'e2e.d': 'Browser and agent prove the key to each other and sign the setup that carries the encryption keys. A compromised signaling server can drop a connection, never watch it or take it over.',
  'e2e.1': 'Key stays after the # in your link', 'e2e.2': 'Mutual HMAC challenge', 'e2e.3': 'Signed offer and answer', 'e2e.4': 'Spec and test vectors in the repo',
  'net.t': 'Built for lossy, far-away links', 'net.d': "Made for the server that's an ocean away, while you're on hotel Wi-Fi.",
  'net.1': 'Pointer drawn on your side', 'net.2': "UDP: a lost packet doesn't stall the frames behind it", 'net.3': 'Straight from your server to your browser', 'net.4': 'More frames and bitrate when the link has room, less at the first sign of loss',
  'works.title': 'What people run on it', 'works.1': 'GUI apps on a headless VPS', 'works.2': 'Debugging browser automation', 'works.3': 'Watching an AI agent work, then taking over', 'works.4': 'GPU and build boxes', 'works.5': 'Machines shared with a team',
  'spd.kicker': "Why it's fast", 'spd.t1': 'The pointer never', 'spd.t2': 'waits for the network.',
  'spd.lede': 'Both lanes follow your mouse. One draws the pointer on your side; the other waits for the video to come back from the server. Drag the slider to the distance between you and yours.',
  'race.hint': 'Move your mouse below', 'race.rtt': 'Server round trip', 'race.local': 'pointer drawn locally', 'race.slowName': 'Pointer in the video',
  's1.t': 'Pointer drawn locally', 's1.d': 'The pointer never waits for the network, however far the server is.',
  's2.t': 'Direct peer-to-peer route', 's2.d': 'Video goes straight from your server to your browser, with nothing in between.', 's2.u': 'relays',
  's3.t': 'UDP transport', 's3.d': "One lost packet doesn't freeze the frames behind it, unlike TCP-based remote desktops.",
  's4.t': 'Smooth video', 's4.d': 'Up to 60 frames a second in H.264, with hardware encoding (VA-API, NVENC) where your server has it.',
  'st.kicker': 'Get started', 'st.t1': 'Three steps,', 'st.t2': "and you're in.",
  'st.lede': 'Install the agent, open the link, done. No ports, no VPN, no client.',
  'st.1.t': 'Install on your server', 'st.1.d': 'One command, one ~20 MB binary. The agent only connects outward, so no ports open.',
  'st.2.t': 'Open the link', 'st.2.d': 'The link carries your secret key. Keep it like a password.',
  'st.3.t': 'Use it', 'st.3.d': 'Work on the desktop yourself, let an agent drive while you watch, or share the machine with your team.',
  copy: 'Copy', copied: 'Copied',
  'tr.1.t': 'Self-host all of it', 'tr.1.d': 'AGPLv3. Docker Compose, Kubernetes or one install script.',
  'tr.2.t': 'Single-file agent', 'tr.2.d': 'One ~20 MB binary for Linux. Windows and Android agents too.',
  'tr.3.t': 'Headless is fine', 'tr.3.d': 'No monitor needed: the installer sets up a virtual display, and it resizes to your browser window.',
  'tr.4.t': 'Measure it yourself', 'tr.4.d': 'The stats overlay breaks latency into network, decode and display. A link simulator and a latency bench are in the repo.',
  'pr.kicker': 'Pricing', 'pr.t1': 'Free to start,', 'pr.t2': 'pay as you grow.', 'pr.more': 'Compare the plans', 'pr.month': '/ month', 'pr.offer': 'Pro and Team are free until {date}. No card needed.', 'pr.offerTag': 'Free for now', 'pr.fine': 'Prices in US dollars, billed monthly; cancel any time. Paddle.com handles payments as our reseller and adds sales tax or VAT where it applies.',
  'pr.free.name': 'Free', 'pr.free.price': '$0', 'pr.free.note': 'forever', 'pr.free.1': 'Up to 2 desktops', 'pr.free.2': 'Teams of up to 3 people', 'pr.free.3': 'Direct connections, end-to-end encrypted', 'pr.free.cta': 'Sign up free',
  'pr.pro.name': 'Pro', 'pr.pro.tag': 'Recommended', 'pr.pro.price': '$4', 'pr.pro.1': 'Up to 10 desktops', 'pr.pro.2': 'Teams of up to 5 people', 'pr.pro.3': 'Relay for networks that block direct connections: 20 GB a month', 'pr.pro.4': '20 share links per desktop', 'pr.pro.cta': 'Get Pro',
  'pr.team.name': 'Team', 'pr.team.price': '$16', 'pr.team.note': 'for the whole team', 'pr.team.1': 'Up to 50 desktops', 'pr.team.2': 'Teams of up to 50 people', 'pr.team.3': 'Relay: 100 GB a month', 'pr.team.4': '50 share links per desktop', 'pr.team.cta': 'Get Team',
  'pr.b.name': 'Self-hosted', 'pr.b.price': 'Free', 'pr.b.note': 'forever, AGPLv3', 'pr.b.1': 'Run the whole service on your own servers', 'pr.b.2': 'Fully open source: read it, change it', 'pr.b.3': 'Community support', 'pr.b.cta': 'View on GitHub',
  'faq.kicker': 'FAQ', 'faq.t1': 'Still have', 'faq.t2': 'questions?', 'faq.more': 'Not answered here? Try the {help}.', 'faq.help': 'help center',
  'faq.1.q': 'How fast is it, really?', 'faq.1.a': 'The pointer is drawn on your side, so it never waits for the network. Everything else, typing included, takes one trip to your server and back plus encoding: the closer the server, the more it feels local. Keys are never lost or reordered, and nothing queues them on the way.',
  'faq.2.q': 'How is this different from VNC or xrdp over SSH?', 'faq.2.a': 'Those need a port or a tunnel, and they run over TCP, where one lost packet holds up everything behind it. Tabdoor needs no inbound port, sends video over UDP with WebRTC, and runs in any browser with nothing to install.',
  'faq.3.q': 'Is it free?', 'faq.3.a': 'The Free plan is: 2 desktops and teams of up to 3, for as long as you like. Pro and Team add more desktops, more people and the relay. The code is open source under AGPLv3, so you can always host it yourself.',
  'faq.4.q': 'Does my screen pass through your servers?', 'faq.4.a': "Not readably. Connections go directly between your server and your browser where the network allows it, end-to-end encrypted. If a network blocks direct connections, Tabdoor tells you why; on Pro and Team, traffic can then go through our relay, which can't see your video either.",
  'faq.5.q': 'What does my server need?', 'faq.5.a': 'Linux with an X11 desktop and a public IP or IPv6 during the beta. For servers without a screen, the installer sets up a lightweight desktop.',
  'final.title': 'Give your server a screen.',
  footer: 'Open source under AGPLv3',
  'legal.terms': 'Terms', 'legal.privacy': 'Privacy', 'legal.refunds': 'Refunds',
  'doc.title': 'Tabdoor · Your Linux server, in a browser tab', 'a.lang': 'Language', 'a.sections': 'Sections', 'a.footer': 'Footer links',
};
type Key = keyof typeof EN;

const ZH: Partial<Record<Key, string>> = {
  'nav.features': '功能', 'nav.speed': '速度', 'nav.pricing': '价格', 'nav.help': '帮助', 'nav.blog': '博客',
  'auth.login': '登录', 'auth.signup': '注册',
  'hero.badge': 'Beta', 'hero.kicker': '开源 · 有免费版',
  // \u200b: where the headline may wrap on a phone (landing.css keeps the rest together).
  'hero.t1': '在浏览器中，', 'hero.t2': '像本地一样使用\u200b你的服务器桌面。',
  'hero.lede': '通过 WebRTC 给服务器一块完整的桌面。不开端口，不用 VPN，不装客户端；端到端加密，连我们的服务器也看不到你的画面。',
  'cta.start': '一条命令开始', 'cta.gh': '在 GitHub 上查看',
  'p.port': '不开端口', 'p.e2e': '端到端加密', 'p.net': '烂网也流畅',
  'mock.direct': '直连', 'mock.conn': '连接', 'mock.fps': '帧率', 'mock.codec': '编码', 'mock.hw': 'H.264 · 硬件', 'mock.rtt': '往返',
  'pil.kicker': '做对的三件事', 'pil.t1': '不暴露，看不见，', 'pil.t2': '还很快。',
  'pil.side': '服务器上装一个 agent。自己用桌面，让 agent 干活你在旁边看，或者和团队共享。',
  'port.t': '防火墙一个口都不用开', 'port.d': 'agent 只向外连接。不用开 5900，不用开 3389，不用 SSH 隧道，安全组也不用动。',
  'e2e.t': '我们看不到你的画面', 'e2e.d': '浏览器和 agent 互相证明持有密钥，并对携带加密密钥的连接协商签名。信令服务器即使被攻破，也只能断开连接，没法偷看，也没法冒充。',
  'e2e.1': '密钥只在链接 # 号后面', 'e2e.2': '双向 HMAC 质询', 'e2e.3': 'offer 和 answer 均签名', 'e2e.4': '协议规范和测试向量都在仓库里',
  'net.t': '为丢包、远距离线路而做', 'net.d': '服务器远在大洋彼岸，你连的是酒店 Wi-Fi，也能用。',
  'net.1': '指针在你这边绘制', 'net.2': 'UDP 传输，丢一个包不会卡住后面的画面', 'net.3': '画面从服务器直达浏览器', 'net.4': '线路有余量就提帧率和码率，一有丢包马上降',
  'works.title': '大家拿它来', 'works.1': '在无头 VPS 上跑图形程序', 'works.2': '调试浏览器自动化', 'works.3': '看 AI agent 干活，随时接手', 'works.4': 'GPU 机和编译机', 'works.5': '和团队共享机器',
  'spd.kicker': '为什么快', 'spd.t1': '指针从不', 'spd.t2': '等网络。',
  'spd.lede': '两条赛道共用你的鼠标：一条在你这边直接绘制指针，另一条要等服务器把画面传回来。拖动滑块，换成你和服务器之间的距离。',
  'race.hint': '在下面动一动鼠标', 'race.rtt': '服务器往返延迟', 'race.local': '指针在本地绘制', 'race.slowName': '指针画在视频里',
  's1.t': '指针在本地绘制', 's1.d': '无论服务器多远，指针都不用等网络。',
  's2.t': '点对点直连', 's2.d': '画面从你的服务器直接传到浏览器，中间不经过任何中转。', 's2.u': '中转',
  's3.t': 'UDP 传输', 's3.d': '丢一个包不会卡住后面的画面，基于 TCP 的远程桌面做不到这一点。',
  's4.t': '流畅画面', 's4.d': 'H.264 编码，最高每秒 60 帧，服务器支持时使用硬件编码（VA-API、NVENC）。',
  'st.kicker': '开始使用', 'st.t1': '三步，', 'st.t2': '开始用。',
  'st.lede': '装好 agent，打开链接，完成。不用开端口，不用 VPN，不用客户端。',
  'st.1.t': '在服务器上安装', 'st.1.d': '一条命令，一个约 20 MB 的文件。agent 只向外连接，不用开放任何端口。',
  'st.2.t': '打开链接', 'st.2.d': '链接里带着你的密钥，请像密码一样保管。',
  'st.3.t': '开始用', 'st.3.d': '自己操作桌面，让 agent 去干活你在旁边看，或者和团队共享这台机器。',
  copy: '复制', copied: '已复制',
  'tr.1.t': '整套都能自己部署', 'tr.1.d': 'AGPLv3。Docker Compose、Kubernetes 或一个安装脚本。',
  'tr.2.t': '单文件 agent', 'tr.2.d': 'Linux 上一个约 20 MB 的文件。也有 Windows 和 Android 版。',
  'tr.3.t': '没有显示器也行', 'tr.3.d': '安装脚本会配好虚拟显示器，分辨率跟着浏览器窗口变。',
  'tr.4.t': '延迟自己测', 'tr.4.d': '统计面板把延迟拆成网络、解码、显示三段。线路模拟脚本和延迟测试工具都在仓库里。',
  'pr.kicker': '价格', 'pr.t1': '免费开始，', 'pr.t2': '按需升级。', 'pr.more': '对比各个套餐', 'pr.month': '/ 月', 'pr.offer': '{date}（含当天）前，Pro 和 Team 都可以免费使用，不用绑卡。', 'pr.offerTag': '限时免费', 'pr.fine': '以美元计价，按月计费，随时可以取消。付款由我们的经销商 Paddle.com 处理，并按当地规定加收销售税或增值税。',
  'pr.free.name': '免费版', 'pr.free.price': '$0', 'pr.free.note': '永久', 'pr.free.1': '最多 2 台桌面', 'pr.free.2': '团队最多 3 人', 'pr.free.3': '直连，端到端加密', 'pr.free.cta': '免费注册',
  'pr.pro.name': 'Pro', 'pr.pro.tag': '推荐', 'pr.pro.price': '$4', 'pr.pro.1': '最多 10 台桌面', 'pr.pro.2': '团队最多 5 人', 'pr.pro.3': '网络无法直连时走中转：每月 20 GB', 'pr.pro.4': '每台桌面 20 个分享链接', 'pr.pro.cta': '升级 Pro',
  'pr.team.name': 'Team', 'pr.team.price': '$16', 'pr.team.note': '整个团队', 'pr.team.1': '最多 50 台桌面', 'pr.team.2': '团队最多 50 人', 'pr.team.3': '中转：每月 100 GB', 'pr.team.4': '每台桌面 50 个分享链接', 'pr.team.cta': '升级 Team',
  'pr.b.name': '自部署', 'pr.b.price': '免费', 'pr.b.note': '永久，AGPLv3', 'pr.b.1': '整套服务部署在你自己的服务器上', 'pr.b.2': '代码完全开源，可审阅、可修改', 'pr.b.3': '社区支持', 'pr.b.cta': '在 GitHub 上查看',
  'faq.kicker': '常见问题', 'faq.t1': '还有', 'faq.t2': '疑问？', 'faq.more': '没找到答案，去{help}看看。', 'faq.help': '帮助中心',
  'faq.1.q': '到底有多快？', 'faq.1.a': '指针在你这边绘制，不等网络。其余操作，包括打字，都要到服务器走一个来回，再加上编解码：服务器离得越近，越像在本地。按键不会丢、不会乱序，路上也不会排队。',
  'faq.2.q': '和 VNC、xrdp 走 SSH 隧道有什么不同？', 'faq.2.a': '它们需要开端口或建隧道，而且走 TCP，丢一个包后面的数据全得等着。Tabdoor 不需要任何入站端口，画面用 WebRTC 走 UDP，任何浏览器打开就能用，什么都不用装。',
  'faq.3.q': '免费吗？', 'faq.3.a': '免费版一直免费：2 台桌面，团队最多 3 人。Pro 和 Team 提供更多桌面、更多成员和中转服务。代码以 AGPLv3 开源，你随时可以自己部署。',
  'faq.4.q': '我的画面会经过你们的服务器吗？', 'faq.4.a': '我们看不到。网络允许时，你的服务器和浏览器直接相连，全程端到端加密。如果网络阻断了直连，Tabdoor 会告诉你原因；Pro 和 Team 这时可以走我们的中转，中转同样看不到你的画面。',
  'faq.5.q': '我的服务器需要什么条件？', 'faq.5.a': '测试期间需要带 X11 桌面的 Linux，以及公网 IP 或 IPv6。没有显示器的服务器，安装脚本会装好一个轻量桌面。',
  'final.title': '给你的服务器一块屏幕。',
  footer: '以 AGPLv3 开源',
  'legal.terms': '服务条款', 'legal.privacy': '隐私政策', 'legal.refunds': '退款政策',
  'doc.title': 'Tabdoor · 在浏览器中，像本地一样使用你的服务器桌面', 'a.lang': '语言', 'a.sections': '页面导航', 'a.footer': '页脚链接',
};

/**
 * Russian typesetting: a one- or two-letter word or a number stays on the line
 * of the word after it, and a dash stays with the word before it, so no line
 * ends in "и", "во" or "~20".
 */
function typesetRu<T extends Record<string, string>>(dict: T): T {
  const fix = (s: string) => s.replace(/(?<=^|[\s(«])([А-Яа-яЁё]{1,2}|~?\d+)\s/g, '$1 ').replace(/\s—/g, ' —');
  return Object.fromEntries(Object.entries(dict).map(([k, v]) => [k, fix(v)])) as T;
}

const RU: Partial<Record<Key, string>> = typesetRu({
  'nav.features': 'Возможности', 'nav.speed': 'Скорость', 'nav.pricing': 'Цены', 'nav.help': 'Помощь', 'nav.blog': 'Блог',
  'auth.login': 'Войти', 'auth.signup': 'Регистрация',
  'hero.badge': 'Бета', 'hero.kicker': 'Открытый код · Есть бесплатный план',
  'hero.t1': 'Ваш Linux‑сервер', 'hero.t2': 'во вкладке браузера.',
  'hero.lede': 'Полноценный рабочий стол сервера по WebRTC. Без открытых портов, без VPN, без клиента, со сквозным шифрованием: даже наши серверы не видят ваш экран.',
  'cta.start': 'Начать одной командой', 'cta.gh': 'Открыть на GitHub',
  'p.port': 'Без открытых портов', 'p.e2e': 'Сквозное шифрование', 'p.net': 'Быстро на плохих сетях',
  'mock.direct': 'Напрямую', 'mock.conn': 'Соединение', 'mock.fps': 'Частота', 'mock.codec': 'Кодек', 'mock.hw': 'H.264 · аппаратно', 'mock.rtt': 'Задержка',
  'pil.kicker': 'Три вещи, сделанные правильно', 'pil.t1': 'Ничего не открыто. Ничего не видно.', 'pil.t2': 'И быстро.',
  'pil.side': 'Один агент на сервере. Работайте сами, дайте агенту поработать под вашим присмотром или поделитесь машиной с командой.',
  'port.t': 'Файрвол остаётся закрытым', 'port.d': 'Агент подключается только наружу. Без 5900, без 3389, без SSH-туннеля, без правок security group.',
  'e2e.t': 'Мы не видим ваш экран', 'e2e.d': 'Браузер и агент доказывают друг другу знание ключа и подписывают согласование, в котором передаются ключи шифрования. Взломанный сигнальный сервер может оборвать соединение, но не подсмотреть и не перехватить его.',
  'e2e.1': 'Ключ хранится после # в ссылке', 'e2e.2': 'Взаимная HMAC-проверка', 'e2e.3': 'Подписанные offer и answer', 'e2e.4': 'Спецификация и тестовые векторы в репозитории',
  'net.t': 'Для дальних сетей с потерями', 'net.d': 'Для сервера за океаном, когда вы сидите на гостиничном Wi-Fi.',
  'net.1': 'Курсор рисуется у вас', 'net.2': 'UDP: потерянный пакет не задерживает кадры за ним', 'net.3': 'Напрямую с сервера в браузер', 'net.4': 'Больше кадров и битрейта, когда канал позволяет, меньше при первых потерях',
  'works.title': 'Для чего его используют', 'works.1': 'GUI-программы на VPS без монитора', 'works.2': 'Отладка автоматизации браузера', 'works.3': 'Следить за ИИ-агентом и перехватывать управление', 'works.4': 'GPU-машины и сборочные серверы', 'works.5': 'Общие машины для команды',
  'spd.kicker': 'Почему быстро', 'spd.t1': 'Курсор никогда', 'spd.t2': 'не ждёт сеть.',
  'spd.lede': 'Обе дорожки повторяют вашу мышь. Одна рисует курсор у вас, другая ждёт, пока видео вернётся с сервера. Подвиньте ползунок под расстояние до вашего сервера.',
  'race.hint': 'Подвигайте мышью ниже', 'race.rtt': 'Задержка до сервера', 'race.local': 'курсор рисуется локально', 'race.slowName': 'Курсор в видео',
  's1.t': 'Курсор рисуется локально', 's1.d': 'Курсор никогда не ждёт сеть, как бы далеко ни был сервер.',
  's2.t': 'Прямое соединение', 's2.d': 'Видео идёт с сервера прямо в браузер, без посредников.', 's2.u': 'посредников',
  's3.t': 'Транспорт UDP', 's3.d': 'Один потерянный пакет не замораживает кадры за ним, в отличие от удалённых столов на TCP.',
  's4.t': 'Плавное видео', 's4.d': 'До 60 кадров в секунду в H.264, с аппаратным кодированием (VA-API, NVENC), если сервер его поддерживает.',
  'st.kicker': 'Начать', 'st.t1': 'Три шага —', 'st.t2': 'и готово.',
  'st.lede': 'Поставьте агент, откройте ссылку — готово. Без портов, без VPN, без клиента.',
  'st.1.t': 'Установите на сервер', 'st.1.d': 'Одна команда, один файл ~20 МБ. Агент подключается только наружу, порты открывать не нужно.',
  'st.2.t': 'Откройте ссылку', 'st.2.d': 'В ссылке ваш секретный ключ. Храните её как пароль.',
  'st.3.t': 'Пользуйтесь', 'st.3.d': 'Работайте на рабочем столе сами, дайте агенту поработать под вашим присмотром или поделитесь машиной с командой.',
  copy: 'Копировать', copied: 'Скопировано',
  'tr.1.t': 'Всё можно развернуть у себя', 'tr.1.d': 'AGPLv3. Docker Compose, Kubernetes или один скрипт установки.',
  'tr.2.t': 'Агент одним файлом', 'tr.2.d': 'Один файл ~20 МБ для Linux. Есть агенты для Windows и Android.',
  'tr.3.t': 'Монитор не нужен', 'tr.3.d': 'Установщик настроит виртуальный дисплей, а разрешение подстроится под окно браузера.',
  'tr.4.t': 'Измерьте сами', 'tr.4.d': 'Панель статистики раскладывает задержку на сеть, декодирование и вывод. Симулятор сети и замер задержки лежат в репозитории.',
  'pr.kicker': 'Цены', 'pr.t1': 'Начните бесплатно,', 'pr.t2': 'платите по мере роста.', 'pr.more': 'Сравнить тарифы', 'pr.month': '/ мес.', 'pr.offer': 'До {date} включительно Pro и Team бесплатны. Карта не нужна.', 'pr.offerTag': 'Пока бесплатно', 'pr.fine': 'Цены в долларах США, оплата помесячно, отменить можно в любой момент. Платежи принимает наш реселлер Paddle.com; он добавляет налог с продаж или НДС, где это требуется.',
  'pr.free.name': 'Free', 'pr.free.price': '$0', 'pr.free.note': 'навсегда', 'pr.free.1': 'До 2 рабочих столов', 'pr.free.2': 'Команды до 3 человек', 'pr.free.3': 'Прямые соединения со сквозным шифрованием', 'pr.free.cta': 'Зарегистрироваться',
  'pr.pro.name': 'Pro', 'pr.pro.tag': 'Рекомендуем', 'pr.pro.price': '$4', 'pr.pro.1': 'До 10 рабочих столов', 'pr.pro.2': 'Команды до 5 человек', 'pr.pro.3': 'Ретранслятор для сетей, где прямое соединение невозможно: 20 ГБ в месяц', 'pr.pro.4': '20 ссылок доступа на рабочий стол', 'pr.pro.cta': 'Перейти на Pro',
  'pr.team.name': 'Team', 'pr.team.price': '$16', 'pr.team.note': 'за всю команду', 'pr.team.1': 'До 50 рабочих столов', 'pr.team.2': 'Команды до 50 человек', 'pr.team.3': 'Ретранслятор: 100 ГБ в месяц', 'pr.team.4': '50 ссылок доступа на рабочий стол', 'pr.team.cta': 'Перейти на Team',
  'pr.b.name': 'Свой сервер', 'pr.b.price': 'Бесплатно', 'pr.b.note': 'навсегда, AGPLv3', 'pr.b.1': 'Весь сервис на ваших собственных серверах', 'pr.b.2': 'Полностью открытый код: читайте, меняйте', 'pr.b.3': 'Поддержка сообщества', 'pr.b.cta': 'Открыть на GitHub',
  'faq.kicker': 'Вопросы', 'faq.t1': 'Остались', 'faq.t2': 'вопросы?', 'faq.more': 'Не нашли ответ? Загляните в {help}.', 'faq.help': 'справочный центр',
  'faq.1.q': 'Насколько это быстро на самом деле?', 'faq.1.a': 'Курсор рисуется у вас, поэтому никогда не ждёт сеть. Всё остальное, включая набор текста, проходит путь до сервера и обратно плюс кодирование: чем ближе сервер, тем больше похоже на локальную работу. Нажатия не теряются, не меняют порядок и нигде не стоят в очереди.',
  'faq.2.q': 'Чем это отличается от VNC или xrdp через SSH?', 'faq.2.a': 'Им нужен порт или туннель, и они работают поверх TCP, где один потерянный пакет задерживает всё, что идёт за ним. Tabdoor не нужен входящий порт, видео идёт по UDP через WebRTC, а работает всё в любом браузере без установки.',
  'faq.3.q': 'Это бесплатно?', 'faq.3.a': 'План Free бесплатен без ограничения по времени: 2 рабочих стола, команды до 3 человек. Pro и Team дают больше рабочих столов, больше людей и ретранслятор. Код открыт под AGPLv3, так что вы всегда можете развернуть его у себя.',
  'faq.4.q': 'Проходит ли мой экран через ваши серверы?', 'faq.4.a': 'Мы его не видим. Где сеть позволяет, сервер и браузер соединяются напрямую, со сквозным шифрованием. Если сеть блокирует прямые соединения, Tabdoor объяснит почему; на Pro и Team трафик тогда пойдёт через наш ретранслятор, который тоже не видит ваше видео.',
  'faq.5.q': 'Что нужно моему серверу?', 'faq.5.a': 'Во время беты — Linux с рабочим столом X11 и публичный IP или IPv6. Для серверов без экрана установщик поставит лёгкий рабочий стол.',
  'final.title': 'Дайте серверу экран.',
  footer: 'Открытый код под AGPLv3',
  'legal.terms': 'Условия', 'legal.privacy': 'Конфиденциальность', 'legal.refunds': 'Возврат средств',
  'doc.title': 'Tabdoor · Ваш Linux-сервер во вкладке браузера', 'a.lang': 'Язык', 'a.sections': 'Разделы', 'a.footer': 'Ссылки внизу страницы',
});

function Logo() {
  return (
    <a className="logo" href="#top" aria-label="Tabdoor">
      <i>›</i>Tabdoor
    </a>
  );
}

function CopyCommand({ text, t }: { text: string; t: Translate<Key> }) {
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLElement>(null);
  return (
    <div className="cmd">
      <code ref={ref}>
        <b>$</b> {text}
      </code>
      <button
        type="button"
        className="btn go sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          } catch {
            const r = document.createRange();
            r.selectNodeContents(ref.current!);
            const s = getSelection()!;
            s.removeAllRanges();
            s.addRange(r);
          }
        }}
      >
        {copied ? t('copied') : t('copy')}
      </button>
    </div>
  );
}

/** Speed lines streaming past behind the hero; they speed up and part around the pointer. */
function Particles({ area }: { area: RefObject<HTMLDivElement | null> }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = canvas.current!;
    const g = c.getContext('2d')!;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    type P = { x: number; y: number; vy: number; v: number; len: number; w: number; color: string };
    let parts: P[] = [];
    let dpr = 1;
    let mouse: { x: number; y: number } | null = null;
    let raf = 0;
    const spawn = (anywhere: boolean): P => {
      const yellow = Math.random() < 0.32;
      const v = (0.6 + Math.random() * 2.6) * dpr;
      return {
        x: anywhere ? Math.random() * c.width : -Math.random() * 120 * dpr,
        y: Math.random() * c.height,
        vy: 0,
        v,
        len: v * (6 + Math.random() * 10),
        w: (yellow ? 1.6 + Math.random() * 1.6 : 1 + Math.random() * 1.2) * dpr,
        color: yellow ? `rgba(255,212,0,${0.75 + Math.random() * 0.25})` : `rgba(11,11,12,${0.1 + Math.random() * 0.14})`,
      };
    };
    const draw = (move: boolean) => {
      const R = 150 * dpr;
      g.clearRect(0, 0, c.width, c.height);
      g.lineCap = 'round';
      for (const p of parts) {
        let boost = 1;
        if (move) {
          if (mouse) {
            const dx = p.x - mouse.x;
            const dy = p.y - mouse.y;
            const dist = Math.hypot(dx, dy);
            if (dist < R) {
              const f = 1 - dist / R;
              p.vy += (dy >= 0 ? 1 : -1) * f * 1.4 * dpr;
              boost = 1 + f * 2.2;
            }
          }
          p.vy *= 0.9;
          p.y += p.vy;
          p.x += p.v * boost;
          if (p.x - p.len > c.width) Object.assign(p, spawn(false));
        }
        g.strokeStyle = p.color;
        g.lineWidth = p.w;
        g.beginPath();
        g.moveTo(p.x - p.len * boost, p.y - p.vy * 3);
        g.lineTo(p.x, p.y);
        g.stroke();
      }
    };
    const fit = () => {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      c.width = Math.round(c.clientWidth * dpr);
      c.height = Math.round(c.clientHeight * dpr);
      parts = Array.from({ length: Math.round((c.clientWidth * c.clientHeight) / 7000) }, () => spawn(true));
      if (reduced) draw(false);
    };
    const ro = new ResizeObserver(fit);
    ro.observe(c);
    fit();
    const el = area.current!;
    const onMove = (e: PointerEvent) => {
      const r = c.getBoundingClientRect();
      mouse = { x: (e.clientX - r.left) * (c.width / r.width), y: (e.clientY - r.top) * (c.height / r.height) };
    };
    const onLeave = () => (mouse = null);
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerleave', onLeave);
    const tick = () => {
      draw(true);
      raf = requestAnimationFrame(tick);
    };
    if (!reduced) raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerleave', onLeave);
    };
  }, [area]);
  return <canvas ref={canvas} className="particles" aria-hidden />;
}

/** The product in a browser window: a desktop, the session toolbar and the stats card. */
function Mockup({ t }: { t: Translate<Key> }) {
  return (
    <div className="mockup">
      <div className="mock-back" aria-hidden />
      <div className="mock-win">
        <div className="mock-bar">
          <span className="dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
          <span className="url">tabdoor.com/c/build-server</span>
          <span className="live">
            <i className="pulse" />
            {t('mock.direct')} · 18 ms
          </span>
        </div>
        <div className="mock-screen" aria-hidden>
          <span className="win a">
            <i />
          </span>
          <span className="win b" />
          <span className="taskbar" />
          <div className="toolbar">
            {['⠿', '⛶', '⇲', '⌘', '⇪', '▤'].map((s, i) => (
              <span key={s} className={i === 3 ? 'on' : undefined}>
                {s}
              </span>
            ))}
          </div>
          <div className="stats">
            <div className="stats-head">
              <span>{t('mock.conn')}</span>
              <b>P2P · UDP</b>
            </div>
            <dl>
              <dt>{t('mock.fps')}</dt>
              <dd>60 fps</dd>
              <dt>{t('mock.codec')}</dt>
              <dd>{t('mock.hw')}</dd>
              <dt>{t('mock.rtt')}</dt>
              <dd>18 ms</dd>
            </dl>
          </div>
          <svg className="mock-cursor" width="22" height="26" viewBox="0 0 22 26">
            <path d="M2 2l17 11-8 1.6L7 23z" fill="#FFD400" stroke="#0B0B0C" strokeWidth="2" strokeLinejoin="round" />
          </svg>
        </div>
      </div>
    </div>
  );
}

/** Both lanes follow one pointer; the slow one shows where it was one round trip ago. */
function PointerRace({ t }: { t: Translate<Key> }) {
  const [rtt, setRtt] = useState(120);
  const rttRef = useRef(rtt);
  rttRef.current = rtt;
  const fastPad = useRef<HTMLDivElement>(null);
  const slowPad = useRef<HTMLDivElement>(null);
  const curFast = useRef<SVGSVGElement>(null);
  const curSlow = useRef<SVGSVGElement>(null);
  const trail = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const hist = [{ t: performance.now() - 2000, x: 0.5, y: 0.5 }];
    let lastUser = -Infinity;
    let raf = 0;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const record = (x: number, y: number, now: number) => hist.push({ t: now, x: Math.min(Math.max(x, 0), 0.96), y: Math.min(Math.max(y, 0), 0.82) });
    const pads = [fastPad.current!, slowPad.current!];
    const onMove = (e: PointerEvent) => {
      const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
      lastUser = performance.now();
      record((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, lastUser);
    };
    pads.forEach((p) => p.addEventListener('pointermove', onMove));
    const frame = (now: number) => {
      if (!reduced && now - lastUser > 2500) {
        const s = now / 1000;
        record(0.48 + 0.38 * Math.sin(s * 1.5), 0.42 + 0.32 * Math.sin(s * 3.0), now);
      }
      const target = now - rttRef.current;
      let late = hist[0];
      for (let i = hist.length - 1; i >= 0; i--) {
        if (hist[i].t <= target) {
          late = hist[i];
          break;
        }
      }
      while (hist.length > 2 && hist[1].t < now - 1200) hist.shift();
      const cur = hist[hist.length - 1];
      const w = pads[1].clientWidth;
      const h = pads[1].clientHeight;
      curFast.current!.style.transform = `translate(${cur.x * pads[0].clientWidth}px, ${cur.y * pads[0].clientHeight}px)`;
      const lx = late.x * w;
      const ly = late.y * h;
      const cx = cur.x * w;
      const cy = cur.y * h;
      curSlow.current!.style.transform = `translate(${lx}px, ${ly}px)`;
      trail.current!.style.width = `${Math.hypot(cx - lx, cy - ly)}px`;
      trail.current!.style.transform = `translate(${lx + 2}px, ${ly + 2}px) rotate(${Math.atan2(cy - ly, cx - lx)}rad)`;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      pads.forEach((p) => p.removeEventListener('pointermove', onMove));
    };
  }, []);

  const cursor = (fill: string) => <path d="M2 2v23l6-5.7 4 9 3.7-1.6-4-8.8H20z" fill={fill} stroke="#0B0B0C" strokeWidth="1.6" strokeLinejoin="round" />;

  return (
    <div className="race">
      <div className="race-head">
        <span className="hint">
          <i className="pulse" />
          {t('race.hint')}
        </span>
        <label>
          {t('race.rtt')}
          <input type="range" min={20} max={400} step={10} value={rtt} onChange={(e) => setRtt(Number(e.target.value))} aria-label={t('race.rtt')} />
          <output>{rtt} ms</output>
        </label>
      </div>
      <div className="lane">
        <div className="lane-top">
          <span>Tabdoor</span>
          <b className="fast">0 ms</b>
        </div>
        <div className="pad" ref={fastPad}>
          <span className="pad-tag">{t('race.local')}</span>
          <svg className="cursor" ref={curFast} viewBox="0 0 22 30" aria-hidden>
            {cursor('#FFD400')}
          </svg>
        </div>
      </div>
      <div className="lane">
        <div className="lane-top">
          <span>{t('race.slowName')}</span>
          <b>+{rtt} ms</b>
        </div>
        <div className="pad" ref={slowPad}>
          <span className="pad-tag">RDP · VNC</span>
          <div className="trail" ref={trail} />
          <svg className="cursor" ref={curSlow} viewBox="0 0 22 30" aria-hidden>
            {cursor('#FFFFFF')}
          </svg>
        </div>
      </div>
    </div>
  );
}

const Tick = () => <span className="tick">✓</span>;

// The pricing cards: the hosted plans (apps/server/src/plans/plans.ts), then
// self-hosting ('b'). Paid plans are picked on the account page after
// signing up (src/lib/offer.ts).
const PLANS = [
  { id: 'free', items: [1, 2, 3], href: '/signup', note: true, paid: false, hot: false },
  { id: 'pro', items: [1, 2, 3, 4], href: planLink('pro'), note: false, paid: true, hot: true },
  { id: 'team', items: [1, 2, 3, 4], href: planLink('team'), note: true, paid: true, hot: false },
  { id: 'b', items: [1, 2, 3], href: REPO, note: true, paid: false, hot: false },
] as const;

export default function Landing() {
  const { lang, setLang, t } = useLang(EN, { zh: ZH, ru: RU });
  const heroArea = useRef<HTMLDivElement>(null);
  const offer = Date.now() < OFFER_END;

  const title = t('doc.title');
  useEffect(() => {
    document.title = title.replace(/\u00a0/g, ' ');
  }, [title]);

  const nav = (
    <>
      <a href="#features">{t('nav.features')}</a>
      <a href="#speed">{t('nav.speed')}</a>
      {/* Static pages (blog/plugin.ts), not app routes: a full page load. */}
      <a href={pricingPage(lang)}>{t('nav.pricing')}</a>
      <a href={helpPage(lang)}>{t('nav.help')}</a>
      <a href={blogPage(lang)}>{t('nav.blog')}</a>
    </>
  );
  const langSwitch = (
    <span className="seg" role="group" aria-label={t('a.lang')}>
      {LANGS.map((l) => (
        <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)}>
          {LANG_LABEL[l]}
        </button>
      ))}
    </span>
  );

  return (
    <div className="landing" lang={LANG_TAG[lang]} id="top">
      <header>
        <div className="wrap">
          <Logo />
          <nav className="nav" aria-label={t('a.sections')}>
            {nav}
          </nav>
          <div className="actions">
            <span className="head-lang">{langSwitch}</span>
            <a className="btn sm ghost gh" href={REPO}>
              ★ GitHub
            </a>
            <Link className="btn sm" to="/login">
              {t('auth.login')}
            </Link>
            <Link className="btn sm ink" to="/signup">
              {t('auth.signup')}
            </Link>
          </div>
        </div>
      </header>

      <main>
        <div className="hero-area" ref={heroArea}>
          <Particles area={heroArea} />
          <section className="wrap hero">
            <span className="kick">
              <span className="badge">{t('hero.badge')}</span>
              {t('hero.kicker')}
            </span>
            <h1 className="h">
              {t('hero.t1')}
              <br />
              <span className="hl">{t('hero.t2')}</span>
            </h1>
            <p className="lede">{t('hero.lede')}</p>
            <div className="ctas">
              <a className="btn go lg" href="#start">
                {t('cta.start')} →
              </a>
              <a className="btn lg" href={REPO}>
                {t('cta.gh')}
              </a>
            </div>
            <div className="chips">
              <span className="chip">
                <i style={{ background: '#FFD400' }} />
                {t('p.port')}
              </span>
              <span className="chip">
                <i style={{ background: '#0B0B0C' }} />
                {t('p.e2e')}
              </span>
              <span className="chip">
                <i style={{ background: '#9A9AA0' }} />
                {t('p.net')}
              </span>
            </div>
            <Mockup t={t} />
          </section>
        </div>

        <section className="wrap sec" id="features">
          <div className="sec-head split">
            <div>
              <div className="sec-k">{t('pil.kicker')}</div>
              <h2 className="h sec-t">
                {t('pil.t1')}
                <br />
                <span className="hl">{t('pil.t2')}</span>
              </h2>
            </div>
            <p>{t('pil.side')}</p>
          </div>
          <div className="pillars">
            <div className="card pillar dark">
              <span className="ic">⇡</span>
              <h3 className="h">{t('port.t')}</h3>
              <p>{t('port.d')}</p>
              <div className="shot">
                <span className="d">inbound</span> › none
                <br />
                <span className="y">outbound</span> › wss://signal
                <br />
                <span className="y">video</span> › WebRTC, peer to peer
                <br />
                <span className="d">firewall</span> › no rules to add
              </div>
            </div>
            <div className="card pillar">
              <span className="ic">🔒</span>
              <h3 className="h">{t('e2e.t')}</h3>
              <p>{t('e2e.d')}</p>
              <ul>
                {(['e2e.1', 'e2e.2', 'e2e.3', 'e2e.4'] as const).map((k) => (
                  <li key={k}>
                    <Tick />
                    {t(k)}
                  </li>
                ))}
              </ul>
            </div>
            <div className="card pillar">
              <span className="ic">◎</span>
              <h3 className="h">{t('net.t')}</h3>
              <p>{t('net.d')}</p>
              <ul>
                {(['net.1', 'net.2', 'net.3', 'net.4'] as const).map((k) => (
                  <li key={k}>
                    <Tick />
                    {t(k)}
                  </li>
                ))}
              </ul>
            </div>
          </div>
          <div className="works">
            <span className="works-k">{t('works.title')}</span>
            {(['works.1', 'works.2', 'works.3', 'works.4', 'works.5'] as const).map((k) => (
              <span key={k} className="chip">
                {t(k)}
              </span>
            ))}
          </div>
        </section>

        <section className="speed" id="speed">
          <div className="wrap">
            <div className="speed-grid">
              <div>
                <div className="sec-k">{t('spd.kicker')}</div>
                <h2 className="h sec-t">
                  {t('spd.t1')}
                  <br />
                  <span className="y">{t('spd.t2')}</span>
                </h2>
                <p className="speed-lede">{t('spd.lede')}</p>
              </div>
              <PointerRace t={t} />
            </div>
            <div className="specs">
              {(
                [
                  ['s1', '0', 'ms'],
                  ['s2', '0', 's2.u'],
                  ['s3', 'UDP', ''],
                  ['s4', '60', 'fps'],
                ] as const
              ).map(([k, v, unit]) => (
                <div key={k} className="spec">
                  <div className="v">
                    {v}
                    {unit && <small>{unit.includes('.') ? t(unit as Key) : unit}</small>}
                  </div>
                  <b>{t(`${k}.t` as Key)}</b>
                  <p>{t(`${k}.d` as Key)}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="wrap sec" id="start">
          <div className="start-grid">
            <div>
              <div className="sec-k">{t('st.kicker')}</div>
              <h2 className="h sec-t">
                {t('st.t1')} <span className="hl">{t('st.t2')}</span>
              </h2>
              <p className="muted">{t('st.lede')}</p>
              <CopyCommand text={INSTALL} t={t} />
            </div>
            <ol className="steps">
              {(['st.1', 'st.2', 'st.3'] as const).map((k, i) => (
                <li key={k} className="card">
                  <span className={`h n n${i + 1}`}>{i + 1}</span>
                  <div>
                    <b>{t(`${k}.t` as Key)}</b>
                    <p>{t(`${k}.d` as Key)}</p>
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>

        <section className="wrap sec-sm">
          <div className="trust">
            {(
              [
                ['tr.1', '</>'],
                ['tr.2', '▣'],
                ['tr.3', '⌂'],
                ['tr.4', '⏱'],
              ] as const
            ).map(([k, icon]) => (
              <div key={k} className="card">
                <span className="ic light">{icon}</span>
                <b>{t(`${k}.t` as Key)}</b>
                <p>{t(`${k}.d` as Key)}</p>
              </div>
            ))}
          </div>
        </section>

        <section className="wrap sec" id="pricing">
          <div className="sec-head center">
            <div className="sec-k">{t('pr.kicker')}</div>
            <h2 className="h sec-t">
              {t('pr.t1')} <span className="hl">{t('pr.t2')}</span>
            </h2>
            {offer && <p className="offer">{t('pr.offer').replace('{date}', offerDay(LANG_TAG[lang]))}</p>}
          </div>
          <div className="plans four">
            {PLANS.map((p) => (
              <div key={p.id} className={p.hot ? 'card plan hot' : 'card plan'}>
                <div className="plan-top">
                  <b>{t(`pr.${p.id}.name` as Key)}</b>
                  {p.hot && <span className="badge">{t(`pr.${p.id}.tag` as Key)}</span>}
                </div>
                <div className="price">
                  <span className="h">{t(`pr.${p.id}.price` as Key)}</span>
                  {offer && p.paid && <span className="badge">{t('pr.offerTag')}</span>}
                  <small>{[p.paid && t('pr.month'), p.note && t(`pr.${p.id}.note` as Key)].filter(Boolean).join(' · ')}</small>
                </div>
                <ul className={p.id === 'b' ? 'grey' : undefined}>
                  {p.items.map((n) => (
                    <li key={n}>
                      <Tick />
                      {t(`pr.${p.id}.${n}` as Key)}
                    </li>
                  ))}
                </ul>
                <a className={p.hot ? 'btn go md' : 'btn md'} href={p.href}>
                  {t(`pr.${p.id}.cta` as Key)}
                </a>
              </div>
            ))}
          </div>
          <p className="plans-more">
            <a href={pricingPage(lang)}>{t('pr.more')} →</a>
          </p>
          <p className="plans-fine">{t('pr.fine')}</p>
        </section>

        <section className="wrap sec" id="faq">
          <div className="faq-grid">
            <div>
              <div className="sec-k">{t('faq.kicker')}</div>
              <h2 className="h sec-t">
                {t('faq.t1')}
                <br />
                {t('faq.t2')}
              </h2>
              <p className="muted">{fmt(t('faq.more'), { help: <a href={helpPage(lang)}>{t('faq.help')}</a> })}</p>
            </div>
            <div className="faq">
              {([1, 2, 3, 4, 5] as const).map((n) => (
                <details key={n} open={n === 1}>
                  <summary>{t(`faq.${n}.q` as Key)}</summary>
                  <p>{t(`faq.${n}.a` as Key)}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        <section className="wrap final-wrap">
          <div className="final">
            <div className="ring" aria-hidden />
            <h2 className="h">{t('final.title')}</h2>
            <div className="final-actions">
              <a className="btn ink lg" href="#start">
                {t('cta.start')} →
              </a>
              <a className="btn lg outline" href={REPO}>
                {t('cta.gh')}
              </a>
            </div>
          </div>
        </section>
      </main>

      <footer className="wrap">
        <Logo />
        <span>{t('footer')}</span>
        <nav aria-label={t('a.footer')}>
          {nav}
          <a href={REPO}>GitHub</a>
          <a href="/legal/terms/">{t('legal.terms')}</a>
          <a href="/legal/privacy/">{t('legal.privacy')}</a>
          <a href="/legal/refunds/">{t('legal.refunds')}</a>
        </nav>
        {langSwitch}
      </footer>
    </div>
  );
}
