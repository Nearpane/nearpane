// The public landing page's (Landing.tsx) texts in each language, its install
// command and its plans.

import { planLink } from '@/lib/offer';

export const REPO = 'https://github.com/Nearpane/nearpane';
// Served by the API (server: updates/install-script.ts), on whatever domain this is.
// Prerendering (src/prerender.tsx) has no address of its own: the build's public one.
export const INSTALL = `curl -fsSL ${typeof location === 'undefined' ? __RDESK_SITE_URL__ : location.origin}/install.sh | sudo bash`;
// The hosted plans' limits (apps/server/src/plans/plans.ts) appear in the
// 'pr.free.*', 'pr.pro.*' and 'pr.team.*' texts below, and on the pricing page
// (blog/pricing.ts): keep them in step.
// The landing page, and so the prices and the links to the legal pages, is
// only in a hosted build (src/lib/hosted.ts).

export const EN = {
  'nav.features': 'Features', 'nav.speed': 'Speed', 'nav.pricing': 'Pricing', 'nav.help': 'Help', 'nav.blog': 'Blog',
  'auth.login': 'Log in', 'auth.signup': 'Sign up',
  'hero.badge': 'Beta', 'hero.kicker': 'Open source · Free plan',
  'hero.t1': 'Your desktop,', 'hero.t2': 'in a browser tab.',
  'hero.lede': 'Open your Linux servers and Windows PCs from any browser, over WebRTC. No ports to open, no VPN, no client to install, and end-to-end encrypted, so even our servers never see your screen.',
  'cta.start': 'Start in one command', 'cta.gh': 'View on GitHub',
  'pil.t1': 'Nothing exposed. Nothing seen.', 'pil.t2': 'Still fast.',
  'pil.side': 'One agent on each machine. Use the desktop yourself, let an AI agent drive it while you watch, or share it with your team.',
  'e2e.d': 'The key stays after the # in your link. Browser and agent prove it to each other, so a compromised signaling server can drop a connection, never watch it or take it over.',
  'spd.lede': 'The pointer on top is drawn on your side, so it moves when your hand does. The one below waits for the video to come back from the other machine. Drag the slider to the distance between you and yours.',
  'home.t': 'Take the whole thing home.',
  'auth.open': 'My desktops',
  'e2e.how': 'How connections are protected', 'e2e.spec': 'Protocol spec and test vectors',
  'shot.t': 'This is the real thing.',
  'shot.d': 'An XFCE desktop on a virtual display with no monitor, open in Chrome. Recorded with both on one machine, so add the round trip to your own server.',
  'shot.alt': 'Screen recording: a Linux desktop used in a browser tab. A terminal is opened, then some code in a text editor, windows are moved, and a small web server is started.',
  'shot.play': 'Play', 'shot.pause': 'Pause',
  'port.t': 'Your firewall stays shut', 'port.d': 'The agent only dials out. No 5900, no 3389, no SSH tunnel, no security-group change.',
  'e2e.t': "We can't see your screen",
  'net.t': 'Built for lossy, far-away links', 'net.d': "Made for the machine that's an ocean away, while you're on hotel Wi-Fi.",
  'net.1': 'Pointer drawn on your side', 'net.2': "UDP: a lost packet doesn't stall the frames behind it", 'net.3': 'Straight from your machine to your browser', 'net.4': 'More frames and bitrate when the link has room, less at the first sign of loss',
  'works.title': 'What people run on it', 'works.1': 'GUI apps on a headless VPS', 'works.2': 'Debugging browser automation', 'works.3': 'Watching an AI agent work, then taking over', 'works.4': 'GPU and build boxes', 'works.5': 'Machines shared with a team',
  'spd.t1': 'The pointer never', 'spd.t2': 'waits for the network.',
  'race.rtt': 'Server round trip', 'race.slowName': 'Pointer in the video',
  's1.t': 'Pointer drawn locally', 's1.d': 'The pointer never waits for the network, however far the server is.',
  's2.t': 'Direct peer-to-peer route', 's2.d': 'Video goes straight from your machine to your browser, with nothing in between.', 's2.u': 'relays',
  's3.t': 'UDP transport', 's3.d': "One lost packet doesn't freeze the frames behind it, unlike TCP-based remote desktops.",
  's4.t': 'Smooth video', 's4.d': 'Up to 60 frames a second in H.264, with hardware encoding (VA-API, NVENC) where your machine has it.',
  'st.t1': 'Three steps,', 'st.t2': "and you're in.",
  'st.lede': 'Install the agent, open the link, done. No ports, no VPN, no client.',
  'st.1.t': 'Install the agent', 'st.1.d': 'This command is for Linux. For Windows, sign up and click Add desktop to get yours. The agent only connects outward, so no ports open.',
  'st.2.t': 'Open the link', 'st.2.d': 'The link carries your secret key. Keep it like a password.',
  'st.3.t': 'Use it', 'st.3.d': 'Work on the desktop yourself, let an agent drive while you watch, or share the machine with your team.',
  copy: 'Copy', copied: 'Copied',
  'tr.1.t': 'Self-host all of it', 'tr.1.d': 'AGPLv3. Docker Compose, Kubernetes or one install script.',
  'tr.2.t': 'Linux, Windows and more', 'tr.2.d': 'Linux (X11) and Windows today. Early builds for macOS (Apple silicon) and Android are on GitHub.',
  'tr.3.t': 'Headless is fine', 'tr.3.d': 'No monitor needed: the installer sets up a virtual display, and it resizes to your browser window.',
  'tr.4.t': 'Measure it yourself', 'tr.4.d': 'The stats overlay breaks latency into network, decode and display. A link simulator and a latency bench are in the repo.',
  'pr.t1': 'Free to start,', 'pr.t2': 'pay as you grow.', 'pr.more': 'Compare the plans', 'pr.month': '/ month', 'pr.offer': 'Pro and Team are free until {date}. No card needed.', 'pr.offerTag': 'Free for now', 'pr.fine': 'Prices in US dollars, billed monthly; cancel any time. Paddle.com handles payments as our reseller and adds sales tax or VAT where it applies.',
  'pr.free.name': 'Free', 'pr.free.price': '$0', 'pr.free.note': 'forever', 'pr.free.1': 'Up to 2 desktops', 'pr.free.2': 'Teams of up to 3 people', 'pr.free.3': 'Direct connections, end-to-end encrypted', 'pr.free.cta': 'Sign up free',
  'pr.pro.name': 'Pro', 'pr.pro.tag': 'Recommended', 'pr.pro.price': '$4', 'pr.pro.1': 'Up to 10 desktops', 'pr.pro.2': 'Teams of up to 5 people', 'pr.pro.3': 'Relay for networks that block direct connections: 20 GB a month', 'pr.pro.4': '20 share links per desktop', 'pr.pro.cta': 'Get Pro',
  'pr.team.name': 'Team', 'pr.team.price': '$16', 'pr.team.note': 'for the whole team', 'pr.team.1': 'Up to 50 desktops', 'pr.team.2': 'Teams of up to 50 people', 'pr.team.3': 'Relay: 100 GB a month', 'pr.team.4': '50 share links per desktop', 'pr.team.cta': 'Get Team',
  'pr.b.name': 'Self-hosted', 'pr.b.price': 'Free', 'pr.b.note': 'forever, AGPLv3', 'pr.b.1': 'Run the whole service on your own servers', 'pr.b.2': 'Fully open source: read it, change it', 'pr.b.3': 'Community support', 'pr.b.cta': 'View on GitHub',
  'faq.t1': 'Still have', 'faq.t2': 'questions?', 'faq.more': 'Not answered here? Try the {help}.', 'faq.help': 'help center',
  'faq.1.q': 'How fast is it, really?', 'faq.1.a': 'The pointer is drawn on your side, so it never waits for the network. Everything else, typing included, takes one trip to the machine and back plus encoding: the closer it is, the more it feels local. Keys are never lost or reordered, and nothing queues them on the way.',
  'faq.2.q': 'How is this different from VNC or xrdp over SSH?', 'faq.2.a': 'Those need a port or a tunnel, and they run over TCP, where one lost packet holds up everything behind it. Tabdoor needs no inbound port, sends video over UDP with WebRTC, and runs in any browser with nothing to install.',
  'faq.3.q': 'Is it free?', 'faq.3.a': 'The Free plan is: 2 desktops and teams of up to 3, for as long as you like. Pro and Team add more desktops, more people and the relay. The code is open source under AGPLv3, so you can always host it yourself.',
  'faq.4.q': 'Does my screen pass through your servers?', 'faq.4.a': "Not readably. Connections go directly between your machine and your browser where the network allows it, end-to-end encrypted. If a network blocks direct connections, Tabdoor tells you why; on Pro and Team, traffic can then go through our relay, which can't see your video either.",
  'faq.5.q': 'Which systems does it work on?', 'faq.5.a': 'Linux with an X11 desktop (Debian or Ubuntu), and Windows 10 or Server 2019 and later, both on x86-64. For servers without a screen, the Linux installer sets up a lightweight desktop. macOS on Apple silicon has an early build you set up by hand. A public IP or IPv6 on the machine helps most with direct connections.',
  'final.title': 'Your desktop is a tab away.',
  footer: 'Open source under AGPLv3',
  'legal.terms': 'Terms', 'legal.privacy': 'Privacy', 'legal.refunds': 'Refunds',
  'doc.title': 'Tabdoor · Remote desktop in your browser, for Linux and Windows',
  'doc.desc': 'Open-source remote desktop for Linux servers and Windows PCs, in a browser tab. No ports to open, no VPN, no client to install, and end-to-end encrypted. Free plan, or self-host it.',
  'a.lang': 'Language', 'a.sections': 'Sections', 'a.footer': 'Footer links',
};
export type Key = keyof typeof EN;

export const ZH: Partial<Record<Key, string>> = {
  'nav.features': '功能', 'nav.speed': '速度', 'nav.pricing': '价格', 'nav.help': '帮助', 'nav.blog': '博客',
  'auth.login': '登录', 'auth.signup': '注册',
  'hero.badge': 'Beta', 'hero.kicker': '开源 · 有免费版',
  // \u200b: where the headline may wrap on a phone (landing.css keeps the rest together).
  'hero.t1': '在浏览器中，', 'hero.t2': '像本地一样使用\u200b你的电脑和服务器。',
  'hero.lede': '用任何浏览器打开你的 Linux 服务器和 Windows 电脑，画面走 WebRTC。不开端口，不用 VPN，不装客户端；端到端加密，连我们的服务器也看不到你的画面。',
  'cta.start': '一条命令开始', 'cta.gh': '在 GitHub 上查看',
  'pil.t1': '不暴露，看不见，', 'pil.t2': '还很快。',
  'pil.side': '每台机器装一个 agent。自己用桌面，让 AI agent 干活你在旁边看，或者和团队共享。',
  'e2e.d': '密钥只在链接 # 号后面。浏览器和 agent 互相证明持有密钥，信令服务器即使被攻破，也只能断开连接，没法偷看，也没法冒充。',
  'spd.lede': '上面的指针在你这边直接绘制，手一动就到。下面的要等远端把画面传回来。拖动滑块，换成你和那台机器之间的距离。',
  'home.t': '整套都能搬回家。',
  'auth.open': '我的桌面',
  'e2e.how': '连接怎么受到保护', 'e2e.spec': '协议规范和测试向量',
  'shot.t': '实际用起来就是这样。',
  'shot.d': '没接显示器的 Linux，虚拟屏幕上跑着 XFCE，在 Chrome 里打开。录制时两端在同一台机器上，你用的时候还要加上到服务器的往返时间。',
  'shot.alt': '录屏：在浏览器标签页里使用一台 Linux 桌面，打开终端，再打开文本编辑器查看代码，拖动窗口，启动一个小的 Web 服务。',
  'shot.play': '播放', 'shot.pause': '暂停',
  // \u200b: where it may wrap on a phone.
  'final.title': '打开标签页，\u200b就是你的桌面。',
  'port.t': '防火墙一个口都不用开', 'port.d': 'agent 只向外连接。不用开 5900，不用开 3389，不用 SSH 隧道，安全组也不用动。',
  'e2e.t': '我们看不到你的画面',
  'net.t': '为丢包、远距离线路而做', 'net.d': '机器远在大洋彼岸，你连的是酒店 Wi-Fi，也能用。',
  'net.1': '指针在你这边绘制', 'net.2': 'UDP 传输，丢一个包不会卡住后面的画面', 'net.3': '画面从你的机器直达浏览器', 'net.4': '线路有余量就提帧率和码率，一有丢包马上降',
  'works.title': '大家拿它来', 'works.1': '在无头 VPS 上跑图形程序', 'works.2': '调试浏览器自动化', 'works.3': '看 AI agent 干活，随时接手', 'works.4': 'GPU 机和编译机', 'works.5': '和团队共享机器',
  'spd.t1': '指针从不', 'spd.t2': '等网络。',
  'race.rtt': '服务器往返延迟', 'race.slowName': '指针画在视频里',
  's1.t': '指针在本地绘制', 's1.d': '无论服务器多远，指针都不用等网络。',
  's2.t': '点对点直连', 's2.d': '画面从你的机器直接传到浏览器，中间不经过任何中转。', 's2.u': '中转',
  's3.t': 'UDP 传输', 's3.d': '丢一个包不会卡住后面的画面，基于 TCP 的远程桌面做不到这一点。',
  's4.t': '流畅画面', 's4.d': 'H.264 编码，最高每秒 60 帧，机器支持时使用硬件编码（VA-API、NVENC）。',
  'st.t1': '三步，', 'st.t2': '开始用。',
  'st.lede': '装好 agent，打开链接，完成。不用开端口，不用 VPN，不用客户端。',
  'st.1.t': '安装 agent', 'st.1.d': '这条命令用于 Linux。Windows 请先注册，再点“添加桌面”拿到命令。agent 只向外连接，不用开放任何端口。',
  'st.2.t': '打开链接', 'st.2.d': '链接里带着你的密钥，请像密码一样保管。',
  'st.3.t': '开始用', 'st.3.d': '自己操作桌面，让 agent 去干活你在旁边看，或者和团队共享这台机器。',
  copy: '复制', copied: '已复制',
  'tr.1.t': '整套都能自己部署', 'tr.1.d': 'AGPLv3。Docker Compose、Kubernetes 或一个安装脚本。',
  'tr.2.t': '不只是 Linux', 'tr.2.d': '现在支持 Linux（X11）和 Windows。macOS（Apple 芯片）和 Android 有早期版本，在 GitHub 上。',
  'tr.3.t': '没有显示器也行', 'tr.3.d': '安装脚本会配好虚拟显示器，分辨率跟着浏览器窗口变。',
  'tr.4.t': '延迟自己测', 'tr.4.d': '统计面板把延迟拆成网络、解码、显示三段。线路模拟脚本和延迟测试工具都在仓库里。',
  'pr.t1': '免费开始，', 'pr.t2': '按需升级。', 'pr.more': '对比各个套餐', 'pr.month': '/ 月', 'pr.offer': '{date}（含当天）前，Pro 和 Team 都可以免费使用，不用绑卡。', 'pr.offerTag': '限时免费', 'pr.fine': '以美元计价，按月计费，随时可以取消。付款由我们的经销商 Paddle.com 处理，并按当地规定加收销售税或增值税。',
  'pr.free.name': '免费版', 'pr.free.price': '$0', 'pr.free.note': '永久', 'pr.free.1': '最多 2 台桌面', 'pr.free.2': '团队最多 3 人', 'pr.free.3': '直连，端到端加密', 'pr.free.cta': '免费注册',
  'pr.pro.name': 'Pro', 'pr.pro.tag': '推荐', 'pr.pro.price': '$4', 'pr.pro.1': '最多 10 台桌面', 'pr.pro.2': '团队最多 5 人', 'pr.pro.3': '网络无法直连时走中转：每月 20 GB', 'pr.pro.4': '每台桌面 20 个分享链接', 'pr.pro.cta': '升级 Pro',
  'pr.team.name': 'Team', 'pr.team.price': '$16', 'pr.team.note': '整个团队', 'pr.team.1': '最多 50 台桌面', 'pr.team.2': '团队最多 50 人', 'pr.team.3': '中转：每月 100 GB', 'pr.team.4': '每台桌面 50 个分享链接', 'pr.team.cta': '升级 Team',
  'pr.b.name': '自部署', 'pr.b.price': '免费', 'pr.b.note': '永久，AGPLv3', 'pr.b.1': '整套服务部署在你自己的服务器上', 'pr.b.2': '代码完全开源，可审阅、可修改', 'pr.b.3': '社区支持', 'pr.b.cta': '在 GitHub 上查看',
  'faq.t1': '还有', 'faq.t2': '疑问？', 'faq.more': '没找到答案，去{help}看看。', 'faq.help': '帮助中心',
  'faq.1.q': '到底有多快？', 'faq.1.a': '指针在你这边绘制，不等网络。其余操作，包括打字，都要到那台机器走一个来回，再加上编解码：离得越近，越像在本地。按键不会丢、不会乱序，路上也不会排队。',
  'faq.2.q': '和 VNC、xrdp 走 SSH 隧道有什么不同？', 'faq.2.a': '它们需要开端口或建隧道，而且走 TCP，丢一个包后面的数据全得等着。Tabdoor 不需要任何入站端口，画面用 WebRTC 走 UDP，任何浏览器打开就能用，什么都不用装。',
  'faq.3.q': '免费吗？', 'faq.3.a': '免费版一直免费：2 台桌面，团队最多 3 人。Pro 和 Team 提供更多桌面、更多成员和中转服务。代码以 AGPLv3 开源，你随时可以自己部署。',
  'faq.4.q': '我的画面会经过你们的服务器吗？', 'faq.4.a': '我们看不到。网络允许时，你的机器和浏览器直接相连，全程端到端加密。如果网络阻断了直连，Tabdoor 会告诉你原因；Pro 和 Team 这时可以走我们的中转，中转同样看不到你的画面。',
  'faq.5.q': '支持哪些系统？', 'faq.5.a': '支持带 X11 桌面的 Linux（Debian 或 Ubuntu），以及 Windows 10、Server 2019 及以上，都需要 x86-64。没有显示器的服务器，Linux 安装脚本会装好一个轻量桌面。Apple 芯片的 macOS 有早期版本，需要手动安装。机器有公网 IP 或 IPv6 时最容易直连。',
  footer: '以 AGPLv3 开源',
  'legal.terms': '服务条款', 'legal.privacy': '隐私政策', 'legal.refunds': '退款政策',
  'doc.title': 'Tabdoor · 浏览器里的远程桌面，支持 Linux 和 Windows',
  'doc.desc': '开源远程桌面，在浏览器标签页里打开你的 Linux 服务器和 Windows 电脑。不用开端口，不用 VPN，不用装客户端，全程端到端加密。有免费方案，也可以自己部署。',
  'a.lang': '语言', 'a.sections': '页面导航', 'a.footer': '页脚链接',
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

export const RU: Partial<Record<Key, string>> = typesetRu({
  'nav.features': 'Возможности', 'nav.speed': 'Скорость', 'nav.pricing': 'Цены', 'nav.help': 'Помощь', 'nav.blog': 'Блог',
  'auth.login': 'Войти', 'auth.signup': 'Регистрация',
  'hero.badge': 'Бета', 'hero.kicker': 'Открытый код · Есть бесплатный план',
  'hero.t1': 'Ваш рабочий стол', 'hero.t2': 'во вкладке браузера.',
  'hero.lede': 'Linux-серверы и компьютеры с Windows в любом браузере, по WebRTC. Без открытых портов, без VPN, без клиента, со сквозным шифрованием: даже наши серверы не видят ваш экран.',
  'cta.start': 'Начать одной командой', 'cta.gh': 'Открыть на GitHub',
  'pil.t1': 'Ничего не открыто. Ничего не видно.', 'pil.t2': 'И быстро.',
  'pil.side': 'Один агент на каждой машине. Работайте сами, дайте ИИ-агенту поработать под вашим присмотром или поделитесь машиной с командой.',
  'e2e.d': 'Ключ остаётся в ссылке после #. Браузер и агент доказывают друг другу, что знают его, поэтому взломанный сигнальный сервер может оборвать соединение, но не подсмотреть и не перехватить его.',
  'spd.lede': 'Верхний курсор рисуется у вас и движется вместе с рукой. Нижний ждёт, пока видео вернётся с удалённой машины. Подвиньте ползунок под расстояние до неё.',
  'home.t': 'Всё это можно забрать домой.',
  'auth.open': 'Мои столы',
  'e2e.how': 'Как защищены соединения', 'e2e.spec': 'Спецификация протокола и тестовые векторы',
  'shot.t': 'Так это выглядит на деле.',
  'shot.d': 'Рабочий стол XFCE на виртуальном экране, без монитора, открыт в Chrome. При записи обе стороны были на одной машине, так что прибавьте задержку до своего сервера.',
  'shot.alt': 'Запись экрана: рабочий стол Linux во вкладке браузера. Открываются терминал и текстовый редактор с кодом, окна перетаскиваются, запускается небольшой веб-сервер.',
  'shot.play': 'Воспроизвести', 'shot.pause': 'Пауза',
  'port.t': 'Файрвол остаётся закрытым', 'port.d': 'Агент подключается только наружу. Без 5900, без 3389, без SSH-туннеля, без правок security group.',
  'e2e.t': 'Мы не видим ваш экран',
  'net.t': 'Для дальних сетей с потерями', 'net.d': 'Для машины за океаном, когда вы сидите на гостиничном Wi-Fi.',
  'net.1': 'Курсор рисуется у вас', 'net.2': 'UDP: потерянный пакет не задерживает кадры за ним', 'net.3': 'Напрямую с вашей машины в браузер', 'net.4': 'Больше кадров и битрейта, когда канал позволяет, меньше при первых потерях',
  'works.title': 'Для чего его используют', 'works.1': 'GUI-программы на VPS без монитора', 'works.2': 'Отладка автоматизации браузера', 'works.3': 'Следить за ИИ-агентом и перехватывать управление', 'works.4': 'GPU-машины и сборочные серверы', 'works.5': 'Общие машины для команды',
  'spd.t1': 'Курсор никогда', 'spd.t2': 'не ждёт сеть.',
  'race.rtt': 'Задержка до сервера', 'race.slowName': 'Курсор в видео',
  's1.t': 'Курсор рисуется локально', 's1.d': 'Курсор никогда не ждёт сеть, как бы далеко ни был сервер.',
  's2.t': 'Прямое соединение', 's2.d': 'Видео идёт с вашей машины прямо в браузер, без посредников.', 's2.u': 'посредников',
  's3.t': 'Транспорт UDP', 's3.d': 'Один потерянный пакет не замораживает кадры за ним, в отличие от удалённых столов на TCP.',
  's4.t': 'Плавное видео', 's4.d': 'До 60 кадров в секунду в H.264, с аппаратным кодированием (VA-API, NVENC), если машина его поддерживает.',
  'st.t1': 'Три шага —', 'st.t2': 'и готово.',
  'st.lede': 'Поставьте агент, откройте ссылку — готово. Без портов, без VPN, без клиента.',
  'st.1.t': 'Установите агент', 'st.1.d': 'Эта команда для Linux. Для Windows зарегистрируйтесь и возьмите свою в окне добавления рабочего стола. Агент подключается только наружу, порты открывать не нужно.',
  'st.2.t': 'Откройте ссылку', 'st.2.d': 'В ссылке ваш секретный ключ. Храните её как пароль.',
  'st.3.t': 'Пользуйтесь', 'st.3.d': 'Работайте на рабочем столе сами, дайте агенту поработать под вашим присмотром или поделитесь машиной с командой.',
  copy: 'Копировать', copied: 'Скопировано',
  'tr.1.t': 'Всё можно развернуть у себя', 'tr.1.d': 'AGPLv3. Docker Compose, Kubernetes или один скрипт установки.',
  'tr.2.t': 'Не только Linux', 'tr.2.d': 'Сейчас: Linux (X11) и Windows. Ранние сборки для macOS (Apple silicon) и Android есть на GitHub.',
  'tr.3.t': 'Монитор не нужен', 'tr.3.d': 'Установщик настроит виртуальный дисплей, а разрешение подстроится под окно браузера.',
  'tr.4.t': 'Измерьте сами', 'tr.4.d': 'Панель статистики раскладывает задержку на сеть, декодирование и вывод. Симулятор сети и замер задержки лежат в репозитории.',
  'pr.t1': 'Начните бесплатно,', 'pr.t2': 'платите по мере роста.', 'pr.more': 'Сравнить тарифы', 'pr.month': '/ мес.', 'pr.offer': 'До {date} включительно Pro и Team бесплатны. Карта не нужна.', 'pr.offerTag': 'Пока бесплатно', 'pr.fine': 'Цены в долларах США, оплата помесячно, отменить можно в любой момент. Платежи принимает наш реселлер Paddle.com; он добавляет налог с продаж или НДС, где это требуется.',
  'pr.free.name': 'Free', 'pr.free.price': '$0', 'pr.free.note': 'навсегда', 'pr.free.1': 'До 2 рабочих столов', 'pr.free.2': 'Команды до 3 человек', 'pr.free.3': 'Прямые соединения со сквозным шифрованием', 'pr.free.cta': 'Зарегистрироваться',
  'pr.pro.name': 'Pro', 'pr.pro.tag': 'Рекомендуем', 'pr.pro.price': '$4', 'pr.pro.1': 'До 10 рабочих столов', 'pr.pro.2': 'Команды до 5 человек', 'pr.pro.3': 'Ретранслятор для сетей, где прямое соединение невозможно: 20 ГБ в месяц', 'pr.pro.4': '20 ссылок доступа на рабочий стол', 'pr.pro.cta': 'Перейти на Pro',
  'pr.team.name': 'Team', 'pr.team.price': '$16', 'pr.team.note': 'за всю команду', 'pr.team.1': 'До 50 рабочих столов', 'pr.team.2': 'Команды до 50 человек', 'pr.team.3': 'Ретранслятор: 100 ГБ в месяц', 'pr.team.4': '50 ссылок доступа на рабочий стол', 'pr.team.cta': 'Перейти на Team',
  'pr.b.name': 'Свой сервер', 'pr.b.price': 'Бесплатно', 'pr.b.note': 'навсегда, AGPLv3', 'pr.b.1': 'Весь сервис на ваших собственных серверах', 'pr.b.2': 'Полностью открытый код: читайте, меняйте', 'pr.b.3': 'Поддержка сообщества', 'pr.b.cta': 'Открыть на GitHub',
  'faq.t1': 'Остались', 'faq.t2': 'вопросы?', 'faq.more': 'Не нашли ответ? Загляните в {help}.', 'faq.help': 'справочный центр',
  'faq.1.q': 'Насколько это быстро на самом деле?', 'faq.1.a': 'Курсор рисуется у вас, поэтому никогда не ждёт сеть. Всё остальное, включая набор текста, проходит путь до машины и обратно плюс кодирование: чем она ближе, тем больше похоже на локальную работу. Нажатия не теряются, не меняют порядок и нигде не стоят в очереди.',
  'faq.2.q': 'Чем это отличается от VNC или xrdp через SSH?', 'faq.2.a': 'Им нужен порт или туннель, и они работают поверх TCP, где один потерянный пакет задерживает всё, что идёт за ним. Tabdoor не нужен входящий порт, видео идёт по UDP через WebRTC, а работает всё в любом браузере без установки.',
  'faq.3.q': 'Это бесплатно?', 'faq.3.a': 'План Free бесплатен без ограничения по времени: 2 рабочих стола, команды до 3 человек. Pro и Team дают больше рабочих столов, больше людей и ретранслятор. Код открыт под AGPLv3, так что вы всегда можете развернуть его у себя.',
  'faq.4.q': 'Проходит ли мой экран через ваши серверы?', 'faq.4.a': 'Мы его не видим. Где сеть позволяет, ваша машина и браузер соединяются напрямую, со сквозным шифрованием. Если сеть блокирует прямые соединения, Tabdoor объяснит почему; на Pro и Team трафик тогда пойдёт через наш ретранслятор, который тоже не видит ваше видео.',
  'faq.5.q': 'Какие системы поддерживаются?', 'faq.5.a': 'Linux с рабочим столом X11 (Debian или Ubuntu), а также Windows 10 и Server 2019 или новее, всё на x86-64. Для серверов без экрана установщик для Linux поставит лёгкий рабочий стол. Для macOS на Apple silicon есть ранняя сборка с ручной установкой. Прямому соединению больше всего помогает публичный IP или IPv6 на машине.',
  'final.title': 'Ваш рабочий стол в одной вкладке.',
  footer: 'Открытый код под AGPLv3',
  'legal.terms': 'Условия', 'legal.privacy': 'Конфиденциальность', 'legal.refunds': 'Возврат средств',
  'doc.title': 'Tabdoor · Удалённый рабочий стол в браузере для Linux и Windows',
  'doc.desc': 'Удалённый рабочий стол с открытым кодом для Linux-серверов и компьютеров с Windows, прямо во вкладке браузера. Без открытых портов, VPN и установки клиента, со сквозным шифрованием. Есть бесплатный тариф.',
  'a.lang': 'Язык', 'a.sections': 'Разделы', 'a.footer': 'Ссылки внизу страницы',
});

// The pricing cards: the hosted plans (apps/server/src/plans/plans.ts), then
// self-hosting ('b'). Paid plans are picked on the account page after
// signing up (src/lib/offer.ts).
export const PLANS = [
  { id: 'free', items: [1, 2, 3], href: '/signup', note: true, paid: false, hot: false },
  { id: 'pro', items: [1, 2, 3, 4], href: planLink('pro'), note: false, paid: true, hot: true },
  { id: 'team', items: [1, 2, 3, 4], href: planLink('team'), note: true, paid: true, hot: false },
  { id: 'b', items: [1, 2, 3], href: REPO, note: true, paid: false, hot: false },
] as const;
