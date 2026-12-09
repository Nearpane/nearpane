import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { LANG_LABEL, LANG_TAG, LANGS, type Translate, useLang } from '@/lib/i18n';
import './landing.css';

// The public landing page, shown at / to anyone not logged in: the race board.

const REPO = 'https://github.com/Nearpane/nearpane';
const INSTALL = 'curl -fsSL https://rdesk.example.com/install.sh | sudo bash';
// The hosted Free plan's limits (apps/server/src/plans/plans.ts) appear in
// 'pr.a.2' below: keep them in step.

const EN = {
  'nav.features': 'Features', 'nav.speed': 'Speed', 'nav.pricing': 'Pricing', 'nav.start': 'Get started',
  'auth.login': 'Log in', 'auth.signup': 'Sign up',
  'hero.kicker': 'Open source · Free during beta',
  'hero.t1': 'Your Linux server,', 'hero.t2': 'in a browser tab.',
  'hero.lede': 'A full desktop for your server, over WebRTC. No ports to open, no VPN, no client to install, and end-to-end encrypted, so even our servers never see your screen.',
  'cta.start': 'Start in one command', 'cta.gh': 'Star on GitHub',
  'p.port': 'No open ports', 'p.e2e': 'End-to-end encrypted', 'p.net': 'Fast on bad links',
  'race.kicker': 'Pointer race · move your mouse',
  'race.lede': 'Both lanes share your mouse. One draws the pointer on your side; the other waits for the video to come back from the server.',
  'race.rtt': 'Server round trip', 'race.local': 'pointer drawn locally', 'race.slowName': 'Pointer in the video',
  'pil.kicker': 'Three things it gets right', 'pil.t1': 'Nothing exposed. Nothing seen.', 'pil.t2': 'Still fast.',
  'port.t': 'Your firewall stays shut', 'port.d': 'The agent only dials out. No 5900, no 3389, no SSH tunnel, no security-group change.',
  'e2e.t': "We can't see your screen", 'e2e.d': 'Browser and agent prove the key to each other and sign the setup that carries the encryption keys. A compromised signaling server can drop a connection, never watch it or take it over.',
  'e2e.1': 'Key stays after the # in your link', 'e2e.2': 'Mutual HMAC challenge', 'e2e.3': 'Signed offer and answer', 'e2e.4': 'Spec and test vectors in the repo',
  'net.t': 'Built for lossy, far-away links', 'net.d': "Made for the server that's an ocean away, while you're on hotel Wi-Fi.",
  'net.1': 'Pointer drawn on your side', 'net.2': "UDP: a lost packet doesn't stall the frames behind it", 'net.3': 'Straight from your server to your browser', 'net.4': 'More frames and bitrate when the link has room, less at the first sign of loss',
  'works.title': 'What people run on it', 'works.1': 'GUI apps on a headless VPS', 'works.2': 'Debugging browser automation', 'works.3': 'Watching an AI agent work, then taking over', 'works.4': 'GPU and build boxes', 'works.5': 'Machines shared with a team',
  'spd.kicker': 'Lap sheet', 'spd.t1': 'Where the speed', 'spd.t2': 'comes from',
  's1.t': 'Pointer drawn locally', 's1.d': 'The pointer never waits for the network, however far the server is.',
  's2.t': 'Direct peer-to-peer route', 's2.d': 'Video goes straight from your server to your browser, with nothing in between.', 's2.u': 'hops',
  's3.t': 'UDP transport', 's3.d': "One lost packet doesn't freeze the frames behind it, unlike TCP-based remote desktops.",
  's4.t': 'Smooth video', 's4.d': 'Up to 60 frames a second in H.264, with hardware encoding (VA-API, NVENC) where your server has it.',
  's5.t': 'Setup', 's5.d': 'Install the agent, open the link, done. No ports, no VPN, no client.', 's5.u': 'command',
  'st.kicker': 'Get started', 'st.title': 'Lights out and away',
  'st.1.t': 'Install on your server', 'st.1.d': 'One command, one ~20 MB binary. The agent only connects outward, so no ports open.',
  'st.2.t': 'Open the link', 'st.2.d': 'The link carries your secret key. Keep it like a password.',
  'st.3.t': 'Use it', 'st.3.d': 'Work on the desktop yourself, let an agent drive while you watch, or share the machine with your team.',
  copy: 'Copy', copied: 'Copied',
  'tr.1.t': 'Self-host all of it', 'tr.1.d': 'AGPLv3. Docker Compose, Kubernetes or one install script.',
  'tr.2.t': 'Single-file agent', 'tr.2.d': 'One ~20 MB binary for Linux. Windows and Android agents too.',
  'tr.3.t': 'Headless is fine', 'tr.3.d': 'No monitor needed: the installer sets up a virtual display, and it resizes to your browser window.',
  'tr.4.t': 'Measure it yourself', 'tr.4.d': 'The stats overlay breaks latency into network, decode and display. A link simulator and a latency bench are in the repo.',
  'pr.kicker': 'Pricing', 'pr.t1': 'Free while', 'pr.t2': 'in beta',
  'pr.a.name': 'Hosted', 'pr.a.price': 'Free', 'pr.a.note': 'during the beta', 'pr.a.1': 'We run the connection service, nothing to set up', 'pr.a.2': 'Up to 2 desktops, teams of up to 3 people', 'pr.a.3': "End-to-end encrypted: we can't watch your video and don't keep it", 'pr.a.cta': 'Start in one command',
  'pr.b.name': 'Self-hosted', 'pr.b.price': 'Free', 'pr.b.note': 'forever, AGPLv3', 'pr.b.1': 'Run the whole service on your own servers', 'pr.b.2': 'Fully open source: read it, change it', 'pr.b.3': 'Community support', 'pr.b.cta': 'Star on GitHub',
  'faq.title': 'Pit stop questions',
  'faq.1.q': 'How fast is it, really?', 'faq.1.a': 'The pointer is drawn on your side, so it never waits for the network. Everything else, typing included, takes one trip to your server and back plus encoding: the closer the server, the more it feels local. Keys are never lost or reordered, and nothing queues them on the way.',
  'faq.2.q': 'How is this different from VNC or xrdp over SSH?', 'faq.2.a': 'Those need a port or a tunnel, and they run over TCP, where one lost packet holds up everything behind it. rdesk needs no inbound port, sends video over UDP with WebRTC, and runs in any browser with nothing to install.',
  'faq.3.q': 'Is it free?', 'faq.3.a': 'Yes, during the beta. The code is open source under AGPLv3, so you can always host it yourself.',
  'faq.4.q': 'Does my screen pass through your servers?', 'faq.4.a': "No. On the free plan every connection goes directly between your server and your browser, end-to-end encrypted. If a network blocks direct connections, rdesk tells you why and what to change. A relay for those networks will come later as a paid option; it can't see your video either.",
  'faq.5.q': 'What does my server need?', 'faq.5.a': 'Linux with an X11 desktop and a public IP or IPv6 during the beta. For servers without a screen, the installer sets up a lightweight desktop.',
  'final.title': 'Give your server a screen.',
  footer: 'rdesk · Open source under AGPLv3',
};
type Key = keyof typeof EN;

const ZH: Partial<Record<Key, string>> = {
  'nav.features': '功能', 'nav.speed': '速度', 'nav.pricing': '价格', 'nav.start': '开始使用',
  'auth.login': '登录', 'auth.signup': '注册',
  'hero.kicker': '开源 · 测试期免费',
  'hero.t1': '你的服务器，', 'hero.t2': '浏览器里打开。',
  'hero.lede': '通过 WebRTC 给服务器一块完整的桌面。不开端口，不用 VPN，不装客户端；端到端加密，连我们的服务器也看不到你的画面。',
  'cta.start': '一条命令开始', 'cta.gh': '在 GitHub 上查看',
  'p.port': '不开端口', 'p.e2e': '端到端加密', 'p.net': '烂网也流畅',
  'race.kicker': '指针竞速 · 动一动鼠标', 'race.lede': '两条赛道共用你的鼠标：一条在你这边直接绘制指针，另一条要等服务器把画面传回来。',
  'race.rtt': '服务器往返延迟', 'race.local': '指针在本地绘制', 'race.slowName': '指针画在视频里',
  'pil.kicker': '做对的三件事', 'pil.t1': '不暴露，看不见，', 'pil.t2': '还很快。',
  'port.t': '防火墙一个口都不用开', 'port.d': 'agent 只向外连接。不用开 5900，不用开 3389，不用 SSH 隧道，安全组也不用动。',
  'e2e.t': '我们看不到你的画面', 'e2e.d': '浏览器和 agent 互相证明持有密钥，并对携带加密密钥的连接协商签名。信令服务器即使被攻破，也只能断开连接，没法偷看，也没法冒充。',
  'e2e.1': '密钥只在链接 # 号后面', 'e2e.2': '双向 HMAC 质询', 'e2e.3': 'offer 和 answer 均签名', 'e2e.4': '协议规范和测试向量都在仓库里',
  'net.t': '为丢包、远距离线路而做', 'net.d': '服务器远在大洋彼岸，你连的是酒店 Wi-Fi，也能用。',
  'net.1': '指针在你这边绘制', 'net.2': 'UDP 传输，丢一个包不会卡住后面的画面', 'net.3': '画面从服务器直达浏览器', 'net.4': '线路有余量就提帧率和码率，一有丢包马上降',
  'works.title': '大家拿它来', 'works.1': '在无头 VPS 上跑图形程序', 'works.2': '调试浏览器自动化', 'works.3': '看 AI agent 干活，随时接手', 'works.4': 'GPU 机和编译机', 'works.5': '和团队共享机器',
  'spd.kicker': '圈速表', 'spd.t1': '快，', 'spd.t2': '快在哪里',
  's1.t': '指针在本地绘制', 's1.d': '无论服务器多远，指针都不用等网络。',
  's2.t': '点对点直连', 's2.d': '画面从你的服务器直接传到浏览器，中间不经过任何中转。', 's2.u': '跳',
  's3.t': 'UDP 传输', 's3.d': '丢一个包不会卡住后面的画面，基于 TCP 的远程桌面做不到这一点。',
  's4.t': '流畅画面', 's4.d': 'H.264 编码，最高每秒 60 帧，服务器支持时使用硬件编码（VA-API、NVENC）。',
  's5.t': '安装', 's5.d': '装好 agent，打开链接，完成。不用开端口，不用 VPN，不用客户端。', 's5.u': '条命令',
  'st.kicker': '开始使用', 'st.title': '绿灯亮起，出发',
  'st.1.t': '在服务器上安装', 'st.1.d': '一条命令，一个约 20 MB 的文件。agent 只向外连接，不用开放任何端口。',
  'st.2.t': '打开链接', 'st.2.d': '链接里带着你的密钥，请像密码一样保管。',
  'st.3.t': '开始用', 'st.3.d': '自己操作桌面，让 agent 去干活你在旁边看，或者和团队共享这台机器。',
  copy: '复制', copied: '已复制',
  'tr.1.t': '整套都能自己部署', 'tr.1.d': 'AGPLv3。Docker Compose、Kubernetes 或一个安装脚本。',
  'tr.2.t': '单文件 agent', 'tr.2.d': 'Linux 上一个约 20 MB 的文件。也有 Windows 和 Android 版。',
  'tr.3.t': '没有显示器也行', 'tr.3.d': '安装脚本会配好虚拟显示器，分辨率跟着浏览器窗口变。',
  'tr.4.t': '延迟自己测', 'tr.4.d': '统计面板把延迟拆成网络、解码、显示三段。线路模拟脚本和延迟测试工具都在仓库里。',
  'pr.kicker': '价格', 'pr.t1': '测试期', 'pr.t2': '全部免费',
  'pr.a.name': '托管版', 'pr.a.price': '免费', 'pr.a.note': '测试期间', 'pr.a.1': '我们托管连接服务，开箱即用', 'pr.a.2': '最多 2 台桌面，团队最多 3 人', 'pr.a.3': '端到端加密，我们看不到也不保存你的画面', 'pr.a.cta': '一条命令开始',
  'pr.b.name': '自部署', 'pr.b.price': '免费', 'pr.b.note': '永久，AGPLv3', 'pr.b.1': '整套服务部署在你自己的服务器上', 'pr.b.2': '代码完全开源，可审阅、可修改', 'pr.b.3': '社区支持', 'pr.b.cta': '在 GitHub 上查看',
  'faq.title': '进站问答',
  'faq.1.q': '到底有多快？', 'faq.1.a': '指针在你这边绘制，不等网络。其余操作，包括打字，都要到服务器走一个来回，再加上编解码：服务器离得越近，越像在本地。按键不会丢、不会乱序，路上也不会排队。',
  'faq.2.q': '和 VNC、xrdp 走 SSH 隧道有什么不同？', 'faq.2.a': '它们需要开端口或建隧道，而且走 TCP，丢一个包后面的数据全得等着。rdesk 不需要任何入站端口，画面用 WebRTC 走 UDP，任何浏览器打开就能用，什么都不用装。',
  'faq.3.q': '免费吗？', 'faq.3.a': '测试期间免费。代码以 AGPLv3 开源，你随时可以自己部署。',
  'faq.4.q': '我的画面会经过你们的服务器吗？', 'faq.4.a': '不会。免费版的每个连接都是你的服务器和浏览器直接相连，全程端到端加密。如果网络阻断了直连，rdesk 会告诉你原因和需要调整的地方。面向这类网络的中转服务以后会作为付费选项提供，它同样看不到你的画面。',
  'faq.5.q': '我的服务器需要什么条件？', 'faq.5.a': '测试期间需要带 X11 桌面的 Linux，以及公网 IP 或 IPv6。没有显示器的服务器，安装脚本会装好一个轻量桌面。',
  'final.title': '给你的服务器一块屏幕。',
  footer: 'rdesk · 以 AGPLv3 开源',
};

/**
 * Russian typesetting: a one- or two-letter word or a number stays on the line
 * of the word after it, and a dash stays with the word before it, so no line
 * ends in "и", "во" or "~20".
 */
function typesetRu<T extends Record<string, string>>(dict: T): T {
  const fix = (s: string) => s.replace(/(?<=^|[\s(«])([А-Яа-яЁё]{1,2}|~?\d+)\s/g, '$1\u00a0').replace(/\s—/g, '\u00a0—');
  return Object.fromEntries(Object.entries(dict).map(([k, v]) => [k, fix(v)])) as T;
}

const RU: Partial<Record<Key, string>> = typesetRu({
  'nav.features': 'Возможности', 'nav.speed': 'Скорость', 'nav.pricing': 'Цены', 'nav.start': 'Начать',
  'auth.login': 'Войти', 'auth.signup': 'Регистрация',
  'hero.kicker': 'Открытый код · Бесплатно в бете',
  'hero.t1': 'Ваш Linux\u2011сервер', 'hero.t2': 'во вкладке браузера.',
  'hero.lede': 'Полноценный рабочий стол сервера по WebRTC. Без открытых портов, без VPN, без клиента, со сквозным шифрованием: даже наши серверы не видят ваш экран.',
  'cta.start': 'Начать одной командой', 'cta.gh': 'Звезда на GitHub',
  'p.port': 'Без открытых портов', 'p.e2e': 'Сквозное шифрование', 'p.net': 'Быстро на плохих сетях',
  'race.kicker': 'Гонка курсоров · подвигайте мышью',
  'race.lede': 'Обе дорожки повторяют вашу мышь. Одна рисует курсор у вас, другая ждёт, пока видео вернётся с сервера.',
  'race.rtt': 'Задержка до сервера', 'race.local': 'курсор рисуется локально', 'race.slowName': 'Курсор в видео',
  'pil.kicker': 'Три вещи, сделанные правильно', 'pil.t1': 'Ничего не открыто. Ничего не видно.', 'pil.t2': 'И быстро.',
  'port.t': 'Файрвол остаётся закрытым', 'port.d': 'Агент подключается только наружу. Без 5900, без 3389, без SSH-туннеля, без правок security group.',
  'e2e.t': 'Мы не видим ваш экран', 'e2e.d': 'Браузер и агент доказывают друг другу знание ключа и подписывают согласование, в котором передаются ключи шифрования. Взломанный сигнальный сервер может оборвать соединение, но не подсмотреть и не перехватить его.',
  'e2e.1': 'Ключ хранится после # в ссылке', 'e2e.2': 'Взаимная HMAC-проверка', 'e2e.3': 'Подписанные offer и answer', 'e2e.4': 'Спецификация и тестовые векторы в репозитории',
  'net.t': 'Для дальних сетей с потерями', 'net.d': 'Для сервера за океаном, когда вы сидите на гостиничном Wi-Fi.',
  'net.1': 'Курсор рисуется у вас', 'net.2': 'UDP: потерянный пакет не задерживает кадры за ним', 'net.3': 'Напрямую с сервера в браузер', 'net.4': 'Больше кадров и битрейта, когда канал позволяет, меньше при первых потерях',
  'works.title': 'Для чего его используют', 'works.1': 'GUI-программы на VPS без монитора', 'works.2': 'Отладка автоматизации браузера', 'works.3': 'Следить за ИИ-агентом и перехватывать управление', 'works.4': 'GPU-машины и сборочные серверы', 'works.5': 'Общие машины для команды',
  'spd.kicker': 'Протокол кругов', 'spd.t1': 'Откуда берётся', 'spd.t2': 'скорость',
  's1.t': 'Курсор рисуется локально', 's1.d': 'Курсор никогда не ждёт сеть, как бы далеко ни был сервер.',
  's2.t': 'Прямое соединение', 's2.d': 'Видео идёт с сервера прямо в браузер, без посредников.', 's2.u': 'узлов',
  's3.t': 'Транспорт UDP', 's3.d': 'Один потерянный пакет не замораживает кадры за ним, в отличие от удалённых столов на TCP.',
  's4.t': 'Плавное видео', 's4.d': 'До 60 кадров в секунду в H.264, с аппаратным кодированием (VA-API, NVENC), если сервер его поддерживает.',
  's5.t': 'Установка', 's5.d': 'Поставьте агент, откройте ссылку — готово. Без портов, без VPN, без клиента.', 's5.u': 'команда',
  'st.kicker': 'Начать', 'st.title': 'Огни погасли — поехали',
  'st.1.t': 'Установите на сервер', 'st.1.d': 'Одна команда, один файл ~20 МБ. Агент подключается только наружу, порты открывать не нужно.',
  'st.2.t': 'Откройте ссылку', 'st.2.d': 'В ссылке ваш секретный ключ. Храните её как пароль.',
  'st.3.t': 'Пользуйтесь', 'st.3.d': 'Работайте на рабочем столе сами, дайте агенту поработать под вашим присмотром или поделитесь машиной с командой.',
  copy: 'Копировать', copied: 'Скопировано',
  'tr.1.t': 'Всё можно развернуть у себя', 'tr.1.d': 'AGPLv3. Docker Compose, Kubernetes или один скрипт установки.',
  'tr.2.t': 'Агент одним файлом', 'tr.2.d': 'Один файл ~20 МБ для Linux. Есть агенты для Windows и Android.',
  'tr.3.t': 'Монитор не нужен', 'tr.3.d': 'Установщик настроит виртуальный дисплей, а разрешение подстроится под окно браузера.',
  'tr.4.t': 'Измерьте сами', 'tr.4.d': 'Панель статистики раскладывает задержку на сеть, декодирование и вывод. Симулятор сети и замер задержки лежат в репозитории.',
  'pr.kicker': 'Цены', 'pr.t1': 'Бесплатно,', 'pr.t2': 'пока бета',
  'pr.a.name': 'Облако', 'pr.a.price': 'Бесплатно', 'pr.a.note': 'во время беты', 'pr.a.1': 'Сервис соединений ведём мы, настраивать нечего', 'pr.a.2': 'До 2 рабочих столов, команды до 3 человек', 'pr.a.3': 'Сквозное шифрование: мы не видим ваше видео и не храним его', 'pr.a.cta': 'Начать одной командой',
  'pr.b.name': 'Свой сервер', 'pr.b.price': 'Бесплатно', 'pr.b.note': 'навсегда, AGPLv3', 'pr.b.1': 'Весь сервис на ваших собственных серверах', 'pr.b.2': 'Полностью открытый код: читайте, меняйте', 'pr.b.3': 'Поддержка сообщества', 'pr.b.cta': 'Звезда на GitHub',
  'faq.title': 'Вопросы на пит-стопе',
  'faq.1.q': 'Насколько это быстро на самом деле?', 'faq.1.a': 'Курсор рисуется у вас, поэтому никогда не ждёт сеть. Всё остальное, включая набор текста, проходит путь до сервера и обратно плюс кодирование: чем ближе сервер, тем больше похоже на локальную работу. Нажатия не теряются, не меняют порядок и нигде не стоят в очереди.',
  'faq.2.q': 'Чем это отличается от VNC или xrdp через SSH?', 'faq.2.a': 'Им нужен порт или туннель, и они работают поверх TCP, где один потерянный пакет задерживает всё, что идёт за ним. rdesk не нужен входящий порт, видео идёт по UDP через WebRTC, а работает всё в любом браузере без установки.',
  'faq.3.q': 'Это бесплатно?', 'faq.3.a': 'Да, во время беты. Код открыт под AGPLv3, так что вы всегда можете развернуть его у себя.',
  'faq.4.q': 'Проходит ли мой экран через ваши серверы?', 'faq.4.a': 'Нет. В бесплатном плане каждое соединение идёт напрямую между сервером и браузером со сквозным шифрованием. Если сеть блокирует прямые соединения, rdesk объяснит почему и что поменять. Ретранслятор для таких сетей появится позже как платная опция; он тоже не видит ваше видео.',
  'faq.5.q': 'Что нужно моему серверу?', 'faq.5.a': 'Во время беты — Linux с рабочим столом X11 и публичный IP или IPv6. Для серверов без экрана установщик поставит лёгкий рабочий стол.',
  'final.title': 'Дайте серверу экран.',
  footer: 'rdesk · Открытый код под AGPLv3',
});

const TICKER = {
  en: ['Local pointer', '60 fps', 'Direct P2P', 'UDP', 'End-to-end encrypted', 'No open ports', 'Self-hostable', 'AGPLv3'],
  zh: ['本地指针', '60 帧', '点对点直连', 'UDP', '端到端加密', '零开放端口', '可自部署', 'AGPLv3'],
  ru: ['Локальный курсор', '60 к/с', 'Прямое P2P', 'UDP', 'Сквозное шифрование', 'Без открытых портов', 'Можно у себя', 'AGPLv3'],
};

/** Text in a slanted button: the button is skewed, the label straightened. */
const B = ({ children }: { children: string }) => <span>{children}</span>;

function CopyCommand({ text, t }: { text: string; t: Translate<Key> }) {
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLElement>(null);
  return (
    <div className="cmd">
      <code ref={ref}>{text}</code>
      <button
        type="button"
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

/** Both lanes follow one pointer; the slow one shows where it was one round trip ago. */
function PointerRace({ t }: { t: Translate<Key> }) {
  const [rtt, setRtt] = useState(250);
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
    const record = (x: number, y: number, now: number) => hist.push({ t: now, x: Math.min(Math.max(x, 0), 0.96), y: Math.min(Math.max(y, 0), 0.92) });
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
        record(0.5 + 0.34 * Math.sin(s * 1.6), 0.5 + 0.28 * Math.sin(s * 3.2), now);
      }
      const target = now - rttRef.current;
      let late = hist[0];
      for (let i = hist.length - 1; i >= 0; i--) {
        if (hist[i].t <= target) {
          late = hist[i];
          break;
        }
      }
      while (hist.length > 2 && hist[1].t < now - 1000) hist.shift();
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
      trail.current!.style.transform = `translate(${lx + 2}px, ${ly + 2}px) rotate(${Math.atan2(ly - cy, lx - cx) + Math.PI}rad)`;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      pads.forEach((p) => p.removeEventListener('pointermove', onMove));
    };
  }, []);

  const cursor = (fill: string) => <path d="M2 2v23l6-5.7 4 9 3.7-1.6-4-8.8H20z" fill={fill} stroke="#000" strokeWidth="1.6" strokeLinejoin="round" />;

  return (
    <div className="race" aria-label="Pointer race">
      <div className="wrap">
        <div className="race-head">
          <div style={{ display: 'grid', gap: 8 }}>
            <span className="kicker" style={{ color: 'var(--yellow)' }}>
              {t('race.kicker')}
            </span>
            <p>{t('race.lede')}</p>
          </div>
          <div className="rtt">
            <label htmlFor="rtt">{t('race.rtt')}</label>
            <input id="rtt" type="range" min={20} max={400} step={10} value={rtt} onChange={(e) => setRtt(Number(e.target.value))} />
            <output htmlFor="rtt">{rtt} ms</output>
          </div>
        </div>
        <div className="lanes">
          <div className="lane fast">
            <div className="lane-top">
              <span className="lane-name">rdesk</span>
              <span className="lane-time">0 ms</span>
            </div>
            <div className="pad" ref={fastPad}>
              <span className="chip">{t('race.local')}</span>
              <svg className="cursor" ref={curFast} viewBox="0 0 22 30" aria-hidden>
                {cursor('#ffd400')}
              </svg>
            </div>
          </div>
          <div className="lane slow">
            <div className="lane-top">
              <span className="lane-name">{t('race.slowName')}</span>
              <span className="lane-time">+{rtt} ms</span>
            </div>
            <div className="pad" ref={slowPad}>
              <span className="chip">RDP · VNC</span>
              <div className="trail" ref={trail} />
              <svg className="cursor" ref={curSlow} viewBox="0 0 22 30" aria-hidden>
                {cursor('#ffffff')}
              </svg>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default function Landing() {
  const { lang, setLang, t } = useLang(EN, { zh: ZH, ru: RU });

  useEffect(() => {
    document.title = 'rdesk · Your Linux server, in a browser tab';
  }, []);

  // Speed lines behind the hero headline, fixed per page load.
  const streaks = useMemo(
    () =>
      Array.from({ length: 14 }, () => ({
        top: `${5 + Math.random() * 90}%`,
        width: `${18 + Math.random() * 30}%`,
        animationDuration: `${0.9 + Math.random() * 1.6}s`,
        animationDelay: `${-Math.random() * 2.5}s`,
        height: `${Math.random() < 0.3 ? 5 : 2}px`,
      })),
    [],
  );
  const words = TICKER[lang];

  return (
    <div className="landing" lang={LANG_TAG[lang]}>
      <header>
        <div className="wrap">
          <a className="logo" href="#top" aria-label="rdesk">
            <i>›</i>rdesk
          </a>
          <nav className="links" aria-label="Sections">
            <a href="#features">{t('nav.features')}</a>
            <a href="#speed">{t('nav.speed')}</a>
            <a href="#pricing">{t('nav.pricing')}</a>
            <a href="#start">{t('nav.start')}</a>
            <a href={REPO}>GitHub</a>
          </nav>
          <div className="lang" role="group" aria-label="Language">
            {LANGS.map((l) => (
              <button key={l} type="button" aria-pressed={lang === l} onClick={() => setLang(l)}>
                {LANG_LABEL[l]}
              </button>
            ))}
          </div>
          <div className="auth">
            <Link className="login" to="/login">
              {t('auth.login')}
            </Link>
            <Link className="btn go sm" to="/signup">
              <B>{t('auth.signup')}</B>
            </Link>
          </div>
        </div>
      </header>

      <main id="top">
        <div className="wrap hero">
          <div className="streaks" aria-hidden>
            {streaks.map((s, i) => (
              <i key={i} style={s} />
            ))}
          </div>
          <span className="kicker">{t('hero.kicker')}</span>
          <h1>
            {t('hero.t1')} <span className="mark">{t('hero.t2')}</span>
          </h1>
          <p className="lede">{t('hero.lede')}</p>
          <div className="ctas">
            <a className="btn go" href="#start">
              <B>{t('cta.start')}</B>
            </a>
            <a className="btn" href={REPO}>
              <B>{t('cta.gh')}</B>
            </a>
          </div>
          <div className="pillars-mini">
            <span>{t('p.port')}</span>
            <span>{t('p.e2e')}</span>
            <span>{t('p.net')}</span>
          </div>
        </div>

        <div className="ticker" aria-hidden>
          {/* Two identical halves so the -50% loop is seamless. */}
          <div className="ticker-track">
            {[...words, ...words, ...words, ...words].map((w, i) => (
              <span key={i}>{w}</span>
            ))}
          </div>
        </div>

        <PointerRace t={t} />

        <section id="features">
          <div className="wrap">
            <div className="sec-head">
              <span className="kicker">{t('pil.kicker')}</span>
              <h2>
                {t('pil.t1')} <span className="mark">{t('pil.t2')}</span>
              </h2>
            </div>
            <div className="pillars">
              <div className="pillar">
                <span className="tag">{t('p.port')}</span>
                <h3>{t('port.t')}</h3>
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
              <div className="pillar">
                <span className="tag">{t('p.e2e')}</span>
                <h3>{t('e2e.t')}</h3>
                <p>{t('e2e.d')}</p>
                <ul>
                  <li>{t('e2e.1')}</li>
                  <li>{t('e2e.2')}</li>
                  <li>{t('e2e.3')}</li>
                  <li>{t('e2e.4')}</li>
                </ul>
              </div>
              <div className="pillar">
                <span className="tag">{t('p.net')}</span>
                <h3>{t('net.t')}</h3>
                <p>{t('net.d')}</p>
                <ul>
                  <li>{t('net.1')}</li>
                  <li>{t('net.2')}</li>
                  <li>{t('net.3')}</li>
                  <li>{t('net.4')}</li>
                </ul>
              </div>
            </div>
            <div className="works">
              <span className="kicker">{t('works.title')}</span>
              <span>{t('works.1')}</span>
              <span>{t('works.2')}</span>
              <span>{t('works.3')}</span>
              <span>{t('works.4')}</span>
              <span>{t('works.5')}</span>
            </div>
          </div>
        </section>

        <section id="speed" className="tight">
          <div className="wrap">
            <div className="sec-head">
              <span className="kicker">{t('spd.kicker')}</span>
              <h2>
                {t('spd.t1')} <span className="mark">{t('spd.t2')}</span>
              </h2>
            </div>
            <div className="laps">
              {(
                [
                  ['S1', 's1', '0', 'ms', true],
                  ['S2', 's2', '0', 's2.u', false],
                  ['S3', 's3', 'UDP', null, false],
                  ['S4', 's4', '60', 'fps', false],
                  ['S5', 's5', '1', 's5.u', false],
                ] as const
              ).map(([n, k, v, unit, best]) => (
                <div key={n} className={`lap${best ? ' best' : ''}`}>
                  <span className="n">{n}</span>
                  <div>
                    <h3>{t(`${k}.t` as Key)}</h3>
                    <p>{t(`${k}.d` as Key)}</p>
                  </div>
                  <span className="v">
                    {v}
                    {unit && <small>{unit.includes('.') ? t(unit as Key) : unit}</small>}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section id="start" className="tight">
          <div className="wrap">
            <div className="sec-head">
              <span className="kicker">{t('st.kicker')}</span>
              <h2>{t('st.title')}</h2>
            </div>
            <ol className="steps">
              {(['st.1', 'st.2', 'st.3'] as const).map((k) => (
                <li key={k}>
                  <h3>{t(`${k}.t` as Key)}</h3>
                  <p>{t(`${k}.d` as Key)}</p>
                </li>
              ))}
            </ol>
            <CopyCommand text={INSTALL} t={t} />
          </div>
        </section>

        <section className="tight">
          <div className="wrap trust">
            {(['tr.1', 'tr.2', 'tr.3', 'tr.4'] as const).map((k) => (
              <div key={k}>
                <b>{t(`${k}.t` as Key)}</b>
                <p>{t(`${k}.d` as Key)}</p>
              </div>
            ))}
          </div>
        </section>

        <section id="pricing" className="tight">
          <div className="wrap">
            <div className="sec-head">
              <span className="kicker">{t('pr.kicker')}</span>
              <h2>
                {t('pr.t1')} <span className="mark">{t('pr.t2')}</span>
              </h2>
            </div>
            <div className="plans">
              <div className="plan hot">
                <h3>{t('pr.a.name')}</h3>
                <div className="price">
                  <span>{t('pr.a.price')}</span>
                  <small>{t('pr.a.note')}</small>
                </div>
                <ul>
                  <li>{t('pr.a.1')}</li>
                  <li>{t('pr.a.2')}</li>
                  <li>{t('pr.a.3')}</li>
                </ul>
                <a className="btn go" href="#start">
                  <B>{t('pr.a.cta')}</B>
                </a>
              </div>
              <div className="plan">
                <h3>{t('pr.b.name')}</h3>
                <div className="price">
                  <span>{t('pr.b.price')}</span>
                  <small>{t('pr.b.note')}</small>
                </div>
                <ul>
                  <li>{t('pr.b.1')}</li>
                  <li>{t('pr.b.2')}</li>
                  <li>{t('pr.b.3')}</li>
                </ul>
                <a className="btn" href={REPO}>
                  <B>{t('pr.b.cta')}</B>
                </a>
              </div>
            </div>
          </div>
        </section>

        <section id="faq" className="tight">
          <div className="wrap">
            <div className="sec-head">
              <h2>{t('faq.title')}</h2>
            </div>
            {([1, 2, 3, 4, 5] as const).map((n) => (
              <details key={n}>
                <summary>{t(`faq.${n}.q` as Key)}</summary>
                <p>{t(`faq.${n}.a` as Key)}</p>
              </details>
            ))}
          </div>
        </section>

        <div className="final">
          <div className="wrap">
            <h2>{t('final.title')}</h2>
            <CopyCommand text={INSTALL} t={t} />
            <div className="ctas">
              <a className="btn" href={REPO}>
                <B>{t('cta.gh')}</B>
              </a>
            </div>
          </div>
        </div>
      </main>

      <footer>
        <div className="wrap">
          <span>{t('footer')}</span>
          <span>© rdesk</span>
        </div>
      </footer>
    </div>
  );
}
