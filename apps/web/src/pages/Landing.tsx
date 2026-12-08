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
  'hero.t1': 'Remote that feels', 'hero.t2': 'local.',
  'hero.lede': 'Let AI drive your servers, jump onto any desktop from a browser, and share machines with your team. Direct WebRTC, a pointer with zero lag, up to 60 frames a second.',
  'cta.start': 'Start in one command', 'cta.gh': 'Star on GitHub',
  'p.ai': 'AI control', 'p.desk': 'Remote desktop', 'p.team': 'Team sharing',
  'race.kicker': 'Pointer race · move your mouse',
  'race.lede': 'Both lanes share your mouse. One draws the pointer on your side; the other waits for the video to come back from the server.',
  'race.rtt': 'Server round trip', 'race.local': 'pointer drawn locally', 'race.slowName': 'Pointer in the video',
  'pil.kicker': 'One agent on your server, three ways to use it', 'pil.t1': 'AI. Desktop. Team.', 'pil.t2': 'All fast.',
  'ai.t': 'Let AI drive your server', 'ai.d': 'Point your agents at a real desktop and shell. Watch every action live and take the wheel whenever you want.',
  'desk.t': 'Any desktop, in a browser', 'desk.d': "Open a link and you're on your server's full desktop. Nothing to install on the computer in front of you.",
  'desk.1': 'Zero-lag local pointer', 'desk.2': 'Clipboard both ways', 'desk.3': 'Drag files in to upload', 'desk.4': 'Screen fits your window',
  'team.t': 'Share machines with your team', 'team.d': 'Give teammates their own access to a server, decide who can watch and who can control, and revoke it in one click.',
  'works.title': 'Works with any agent', 'works.1': 'Computer-use agents', 'works.2': 'Browser automation', 'works.3': 'Coding agents', 'works.4': 'Scripts and cron jobs', 'works.5': 'GPU training boxes',
  'spd.kicker': 'Lap sheet', 'spd.t1': 'Where the speed', 'spd.t2': 'comes from',
  's1.t': 'Pointer drawn locally', 's1.d': 'The cursor never waits for the network, however far the server is.',
  's2.t': 'Direct peer-to-peer route', 's2.d': 'Whenever the network allows, video goes straight from your server to your browser, with nothing in between.', 's2.u': 'hops',
  's3.t': 'UDP transport', 's3.d': "One lost packet doesn't freeze the frames behind it, unlike TCP-based remote desktops.",
  's4.t': 'Smooth video', 's4.d': 'Up to 60 frames a second in H.264, with hardware encoding where your server has it.',
  's5.t': 'Setup', 's5.d': 'Install the agent, open the link, done. No ports, no VPN, no client.', 's5.u': 'command',
  'st.kicker': 'Get started', 'st.title': 'Lights out and away',
  'st.1.t': 'Install on your server', 'st.1.d': 'One command. The agent only connects outward, so no ports open.',
  'st.2.t': 'Open the link', 'st.2.d': 'The link carries your secret key. Keep it like a password.',
  'st.3.t': 'Drive, delegate, share', 'st.3.d': 'Use the desktop yourself, hand it to an AI agent, or invite your team.',
  copy: 'Copy', copied: 'Copied',
  'tr.1.t': 'End-to-end encrypted', 'tr.1.d': 'The key lives after the # in your link and never reaches our servers.',
  'tr.2.t': 'No open ports', 'tr.2.d': 'The agent dials out. Nothing on your server listens to the internet.',
  'tr.3.t': 'Your own machine', 'tr.3.d': 'Your server, your data. We only help the two ends find each other.',
  'tr.4.t': 'Open source', 'tr.4.d': 'AGPLv3. Read every line, or host the whole service yourself.',
  'pr.kicker': 'Pricing', 'pr.t1': 'Free while', 'pr.t2': 'in beta',
  'pr.a.name': 'Hosted', 'pr.a.price': 'Free', 'pr.a.note': 'during the beta', 'pr.a.1': 'We run the connection service, nothing to set up', 'pr.a.2': 'Up to 2 desktops, teams of up to 3 people', 'pr.a.3': "End-to-end encrypted: we can't watch your video and don't keep it", 'pr.a.cta': 'Start in one command',
  'pr.b.name': 'Self-hosted', 'pr.b.price': 'Free', 'pr.b.note': 'forever, AGPLv3', 'pr.b.1': 'Run the whole service on your own servers', 'pr.b.2': 'Fully open source: read it, change it', 'pr.b.3': 'Community support', 'pr.b.cta': 'Star on GitHub',
  'faq.title': 'Pit stop questions',
  'faq.1.q': 'How fast is it, really?', 'faq.1.a': "Your pointer moves with zero network delay because it's drawn on your side. Everything else is limited by the distance to your server: the closer it is, the more it feels local.",
  'faq.2.q': 'Which AI agents work with it?', 'faq.2.a': 'Any agent that runs on Linux and works with a desktop or a shell. rdesk gives you a live view of that machine and lets you take over at any moment.',
  'faq.3.q': 'Is it free?', 'faq.3.a': 'Yes, during the beta. The code is open source under AGPLv3, so you can always host it yourself.',
  'faq.4.q': 'Does my screen pass through your servers?', 'faq.4.a': "No. On the free plan every connection goes directly between your server and your browser, end-to-end encrypted. If a network blocks direct connections, rdesk tells you why and what to change. A relay for those networks will come later as a paid option; it can't see your video either.",
  'faq.5.q': 'What does my server need?', 'faq.5.a': 'Linux with an X11 desktop and a public IP or IPv6 during the beta. For servers without a screen, the installer sets up a lightweight desktop.',
  'final.title': 'Stop waiting on your remote.',
  footer: 'rdesk · Open source under AGPLv3',
};
type Key = keyof typeof EN;

const ZH: Partial<Record<Key, string>> = {
  'nav.features': '功能', 'nav.speed': '速度', 'nav.pricing': '价格', 'nav.start': '开始使用',
  'auth.login': '登录', 'auth.signup': '注册',
  'hero.kicker': '开源 · 测试期免费',
  'hero.t1': '远程，', 'hero.t2': '快得像本地。',
  'hero.lede': '让 AI 操控你的服务器，在浏览器里直接打开任何远程桌面，还能和团队共享机器。WebRTC 直连，鼠标零延迟，最高每秒 60 帧。',
  'cta.start': '一条命令开始', 'cta.gh': '在 GitHub 上查看',
  'p.ai': 'AI 操控', 'p.desk': '远程桌面', 'p.team': '团队共享',
  'race.kicker': '指针竞速 · 动一动鼠标', 'race.lede': '两条赛道共用你的鼠标：一条在你这边直接绘制指针，另一条要等服务器把画面传回来。',
  'race.rtt': '服务器往返延迟', 'race.local': '指针在本地绘制', 'race.slowName': '指针画在视频里',
  'pil.kicker': '服务器上装一个 agent，三种用法', 'pil.t1': 'AI、桌面、团队。', 'pil.t2': '全都快。',
  'ai.t': '让 AI 操控你的服务器', 'ai.d': '让你的 agent 直接操作真实的桌面和终端。每一步都能实时看到，想接手随时接手。',
  'desk.t': '任何桌面，浏览器即开', 'desk.d': '打开链接，就进入服务器的完整桌面。眼前的电脑什么都不用装。',
  'desk.1': '本地指针，零延迟', 'desk.2': '剪贴板双向同步', 'desk.3': '拖入文件即可上传', 'desk.4': '画面自动适配窗口',
  'team.t': '和团队共享机器', 'team.d': '给队友分配各自的访问权限，决定谁只能看、谁能操作，一键即可收回。',
  'works.title': '适配各种 agent', 'works.1': 'Computer-use 智能体', 'works.2': '浏览器自动化', 'works.3': '编程 agent', 'works.4': '脚本与定时任务', 'works.5': 'GPU 训练机',
  'spd.kicker': '圈速表', 'spd.t1': '快，', 'spd.t2': '快在哪里',
  's1.t': '指针在本地绘制', 's1.d': '无论服务器多远，鼠标都不用等网络。',
  's2.t': '点对点直连', 's2.d': '只要网络允许，画面就从你的服务器直接传到浏览器，中间不经过任何中转。', 's2.u': '跳',
  's3.t': 'UDP 传输', 's3.d': '丢一个包不会卡住后面的画面，基于 TCP 的远程桌面做不到这一点。',
  's4.t': '流畅画面', 's4.d': 'H.264 编码，最高每秒 60 帧，服务器支持时使用硬件编码。',
  's5.t': '安装', 's5.d': '装好 agent，打开链接，完成。不用开端口，不用 VPN，不用客户端。', 's5.u': '条命令',
  'st.kicker': '开始使用', 'st.title': '绿灯亮起，出发',
  'st.1.t': '在服务器上安装', 'st.1.d': '一条命令。agent 只向外连接，不用开放任何端口。',
  'st.2.t': '打开链接', 'st.2.d': '链接里带着你的密钥，请像密码一样保管。',
  'st.3.t': '自己用、交给 AI、或共享', 'st.3.d': '自己操作桌面，交给 AI agent 去干活，或者邀请团队一起用。',
  copy: '复制', copied: '已复制',
  'tr.1.t': '端到端加密', 'tr.1.d': '密钥在链接 # 号后面，永远不会到达我们的服务器。',
  'tr.2.t': '零开放端口', 'tr.2.d': 'agent 主动向外连接，服务器上没有任何对外监听的端口。',
  'tr.3.t': '你自己的机器', 'tr.3.d': '服务器和数据都是你的，我们只负责让两端找到彼此。',
  'tr.4.t': '开源', 'tr.4.d': 'AGPLv3。每一行代码都能审阅，也可以完全自己部署。',
  'pr.kicker': '价格', 'pr.t1': '测试期', 'pr.t2': '全部免费',
  'pr.a.name': '托管版', 'pr.a.price': '免费', 'pr.a.note': '测试期间', 'pr.a.1': '我们托管连接服务，开箱即用', 'pr.a.2': '最多 2 台桌面，团队最多 3 人', 'pr.a.3': '端到端加密，我们看不到也不保存你的画面', 'pr.a.cta': '一条命令开始',
  'pr.b.name': '自部署', 'pr.b.price': '免费', 'pr.b.note': '永久，AGPLv3', 'pr.b.1': '整套服务部署在你自己的服务器上', 'pr.b.2': '代码完全开源，可审阅、可修改', 'pr.b.3': '社区支持', 'pr.b.cta': '在 GitHub 上查看',
  'faq.title': '进站问答',
  'faq.1.q': '到底有多快？', 'faq.1.a': '鼠标指针在你这边绘制，完全没有网络延迟。其余操作的速度取决于你和服务器之间的距离：离得越近，越像在本地。',
  'faq.2.q': '支持哪些 AI agent？', 'faq.2.a': '任何能在 Linux 上运行、操作桌面或终端的 agent 都可以。rdesk 让你实时看到那台机器，并随时接手。',
  'faq.3.q': '免费吗？', 'faq.3.a': '测试期间免费。代码以 AGPLv3 开源，你随时可以自己部署。',
  'faq.4.q': '我的画面会经过你们的服务器吗？', 'faq.4.a': '不会。免费版的每个连接都是你的服务器和浏览器直接相连，全程端到端加密。如果网络阻断了直连，rdesk 会告诉你原因和需要调整的地方。面向这类网络的中转服务以后会作为付费选项提供，它同样看不到你的画面。',
  'faq.5.q': '我的服务器需要什么条件？', 'faq.5.a': '测试期间需要带 X11 桌面的 Linux，以及公网 IP 或 IPv6。没有显示器的服务器，安装脚本会装好一个轻量桌面。',
  'final.title': '别再等你的远程桌面了。',
  footer: 'rdesk · 以 AGPLv3 开源',
};

const RU: Partial<Record<Key, string>> = {
  'nav.features': 'Возможности', 'nav.speed': 'Скорость', 'nav.pricing': 'Цены', 'nav.start': 'Начать',
  'auth.login': 'Войти', 'auth.signup': 'Регистрация',
  'hero.kicker': 'Открытый код · Бесплатно в бета-версии',
  'hero.t1': 'Удалённо, но', 'hero.t2': 'как локально.',
  'hero.lede': 'Доверьте серверы ИИ, открывайте любой рабочий стол прямо в браузере и делитесь машинами с командой. Прямой WebRTC, курсор без задержки, до 60 кадров в секунду.',
  'cta.start': 'Начать одной командой', 'cta.gh': 'Звезда на GitHub',
  'p.ai': 'Управление ИИ', 'p.desk': 'Удалённый рабочий стол', 'p.team': 'Общий доступ',
  'race.kicker': 'Гонка курсоров · подвигайте мышью',
  'race.lede': 'Обе дорожки повторяют вашу мышь. Одна рисует курсор у вас, другая ждёт, пока видео вернётся с сервера.',
  'race.rtt': 'Задержка до сервера', 'race.local': 'курсор рисуется локально', 'race.slowName': 'Курсор в видео',
  'pil.kicker': 'Один агент на сервере, три способа работы', 'pil.t1': 'ИИ. Рабочий стол. Команда.', 'pil.t2': 'Всё быстро.',
  'ai.t': 'Пусть сервером управляет ИИ', 'ai.d': 'Дайте своим агентам настоящий рабочий стол и терминал. Следите за каждым действием вживую и перехватывайте управление в любой момент.',
  'desk.t': 'Любой рабочий стол в браузере', 'desk.d': 'Откройте ссылку — и вы на полном рабочем столе сервера. На компьютер перед вами ничего ставить не нужно.',
  'desk.1': 'Локальный курсор без задержки', 'desk.2': 'Буфер обмена в обе стороны', 'desk.3': 'Перетащите файлы для загрузки', 'desk.4': 'Экран подстраивается под окно',
  'team.t': 'Делитесь машинами с командой', 'team.d': 'Выдайте коллегам собственный доступ к серверу, решите, кто смотрит, а кто управляет, и отзовите доступ в один клик.',
  'works.title': 'Работает с любым агентом', 'works.1': 'Агенты computer-use', 'works.2': 'Автоматизация браузера', 'works.3': 'Агенты для кода', 'works.4': 'Скрипты и cron', 'works.5': 'Машины для обучения на GPU',
  'spd.kicker': 'Протокол кругов', 'spd.t1': 'Откуда берётся', 'spd.t2': 'скорость',
  's1.t': 'Курсор рисуется локально', 's1.d': 'Курсор никогда не ждёт сеть, как бы далеко ни был сервер.',
  's2.t': 'Прямое соединение', 's2.d': 'Когда сеть позволяет, видео идёт с сервера прямо в браузер, без посредников.', 's2.u': 'узлов',
  's3.t': 'Транспорт UDP', 's3.d': 'Один потерянный пакет не замораживает кадры за ним, в отличие от удалённых столов на TCP.',
  's4.t': 'Плавное видео', 's4.d': 'До 60 кадров в секунду в H.264, с аппаратным кодированием, если сервер его поддерживает.',
  's5.t': 'Установка', 's5.d': 'Поставьте агент, откройте ссылку — готово. Без портов, без VPN, без клиента.', 's5.u': 'команда',
  'st.kicker': 'Начать', 'st.title': 'Огни погасли — поехали',
  'st.1.t': 'Установите на сервер', 'st.1.d': 'Одна команда. Агент подключается только наружу, порты открывать не нужно.',
  'st.2.t': 'Откройте ссылку', 'st.2.d': 'В ссылке ваш секретный ключ. Храните её как пароль.',
  'st.3.t': 'Работайте, поручайте, делитесь', 'st.3.d': 'Пользуйтесь рабочим столом сами, отдайте его ИИ-агенту или пригласите команду.',
  copy: 'Копировать', copied: 'Скопировано',
  'tr.1.t': 'Сквозное шифрование', 'tr.1.d': 'Ключ хранится после # в ссылке и никогда не попадает на наши серверы.',
  'tr.2.t': 'Без открытых портов', 'tr.2.d': 'Агент подключается сам. На сервере ничего не слушает интернет.',
  'tr.3.t': 'Ваша собственная машина', 'tr.3.d': 'Ваш сервер, ваши данные. Мы только помогаем двум сторонам найти друг друга.',
  'tr.4.t': 'Открытый код', 'tr.4.d': 'AGPLv3. Читайте каждую строку или разверните весь сервис у себя.',
  'pr.kicker': 'Цены', 'pr.t1': 'Бесплатно,', 'pr.t2': 'пока бета',
  'pr.a.name': 'Облако', 'pr.a.price': 'Бесплатно', 'pr.a.note': 'во время беты', 'pr.a.1': 'Сервис соединений ведём мы, настраивать нечего', 'pr.a.2': 'До 2 рабочих столов, команды до 3 человек', 'pr.a.3': 'Сквозное шифрование: мы не видим ваше видео и не храним его', 'pr.a.cta': 'Начать одной командой',
  'pr.b.name': 'Свой сервер', 'pr.b.price': 'Бесплатно', 'pr.b.note': 'навсегда, AGPLv3', 'pr.b.1': 'Весь сервис на ваших собственных серверах', 'pr.b.2': 'Полностью открытый код: читайте, меняйте', 'pr.b.3': 'Поддержка сообщества', 'pr.b.cta': 'Звезда на GitHub',
  'faq.title': 'Вопросы на пит-стопе',
  'faq.1.q': 'Насколько это быстро на самом деле?', 'faq.1.a': 'Курсор движется без сетевой задержки, потому что рисуется у вас. Всё остальное зависит от расстояния до сервера: чем он ближе, тем больше похоже на локальную работу.',
  'faq.2.q': 'С какими ИИ-агентами это работает?', 'faq.2.a': 'С любым агентом, который работает в Linux с рабочим столом или терминалом. rdesk показывает эту машину вживую и позволяет перехватить управление в любой момент.',
  'faq.3.q': 'Это бесплатно?', 'faq.3.a': 'Да, во время беты. Код открыт под AGPLv3, так что вы всегда можете развернуть его у себя.',
  'faq.4.q': 'Проходит ли мой экран через ваши серверы?', 'faq.4.a': 'Нет. В бесплатном плане каждое соединение идёт напрямую между сервером и браузером со сквозным шифрованием. Если сеть блокирует прямые соединения, rdesk объяснит почему и что поменять. Ретранслятор для таких сетей появится позже как платная опция; он тоже не видит ваше видео.',
  'faq.5.q': 'Что нужно моему серверу?', 'faq.5.a': 'Во время беты — Linux с рабочим столом X11 и публичный IP или IPv6. Для серверов без экрана установщик поставит лёгкий рабочий стол.',
  'final.title': 'Хватит ждать удалённый стол.',
  footer: 'rdesk · Открытый код под AGPLv3',
};

const TICKER = {
  en: ['0 ms pointer', '60 fps', 'Direct P2P', 'UDP', 'End-to-end encrypted', 'No open ports', 'AI control', 'Team sharing'],
  zh: ['指针 0 毫秒', '60 帧', '点对点直连', 'UDP', '端到端加密', '零开放端口', 'AI 操控', '团队共享'],
  ru: ['Курсор 0 мс', '60 к/с', 'Прямое P2P', 'UDP', 'Сквозное шифрование', 'Без открытых портов', 'Управление ИИ', 'Общий доступ'],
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
    document.title = 'rdesk · Remote that feels local';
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
            <span>{t('p.ai')}</span>
            <span>{t('p.desk')}</span>
            <span>{t('p.team')}</span>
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
                <span className="tag">{t('p.ai')}</span>
                <h3>{t('ai.t')}</h3>
                <p>{t('ai.d')}</p>
                <div className="shot">
                  <span className="y">agent</span> › open browser
                  <br />
                  <span className="y">agent</span> › click "Deploy"
                  <br />
                  <span className="y">agent</span> › type "deploy --prod"
                  <br />
                  <span className="d">you</span> › take over
                </div>
              </div>
              <div className="pillar">
                <span className="tag">{t('p.desk')}</span>
                <h3>{t('desk.t')}</h3>
                <p>{t('desk.d')}</p>
                <ul>
                  <li>{t('desk.1')}</li>
                  <li>{t('desk.2')}</li>
                  <li>{t('desk.3')}</li>
                  <li>{t('desk.4')}</li>
                </ul>
              </div>
              <div className="pillar">
                <span className="tag">{t('p.team')}</span>
                <h3>{t('team.t')}</h3>
                <p>{t('team.d')}</p>
                <div className="avatars" aria-hidden>
                  <span style={{ background: '#ffd400' }}>AL</span>
                  <span style={{ background: '#9be7ff' }}>MK</span>
                  <span style={{ background: '#ffb3c7' }}>JS</span>
                  <span style={{ background: '#c8f7a6' }}>+4</span>
                </div>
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
