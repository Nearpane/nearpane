import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { LogoMark } from '@/components/Logo';
import './landing.css';

// The public landing page, shown at / to anyone not logged in.

const REPO = 'https://github.com/Nearpane/nearpane';
const INSTALL = 'curl -fsSL https://rdesk.example.com/install.sh | sudo bash';

const EN = {
  'nav.features': 'Features', 'nav.speed': 'Speed', 'nav.pricing': 'Pricing', 'nav.start': 'Get started', 'nav.help': 'Help',
  'auth.login': 'Log in', 'auth.signup': 'Sign up',
  'hero.kicker': 'Open source · Free during beta',
  'hero.t1': 'Remote that feels', 'hero.t2': 'local.',
  'hero.lede': 'Let AI drive your servers, jump onto any desktop from a browser, and share machines with your team. Direct WebRTC, a pointer with zero lag, up to 60 frames a second.',
  'hero.live': 'Live · build-server-02',
  'cta.start': 'Start in one command', 'cta.gh': 'Star on GitHub',
  'p.ai': 'AI control', 'p.desk': 'Remote desktop', 'p.team': 'Team sharing',
  'r.ptr': 'Pointer delay', 'r.fps': 'Frame rate', 'r.route': 'Route', 'r.transport': 'Transport', 'r.ports': 'Open ports', 'r.crypto': 'Encryption',
  'race.kicker': 'Pointer race · move your mouse', 'race.title': 'Your pointer never waits.',
  'race.lede': 'Both lanes share your mouse. One draws the pointer on your side; the other waits for the video to come back from the server.',
  'race.rtt': 'Server round trip', 'race.local': 'pointer drawn locally', 'race.slowName': 'Pointer in the video',
  'pil.kicker': 'One agent on your server, three ways to use it', 'pil.t1': 'AI. Desktop. Team.', 'pil.t2': 'All fast.',
  'ai.t': 'Let AI drive your server', 'ai.d': 'Point your agents at a real desktop and shell. Watch every action live and take the wheel whenever you want.', 'ai.you': 'you › take over',
  'desk.t': 'Any desktop, in a browser', 'desk.d': "Open a link and you're on your server's full desktop. Nothing to install on the computer in front of you.",
  'desk.1': 'Zero-lag local pointer', 'desk.2': 'Clipboard both ways', 'desk.3': 'Drag files in to upload', 'desk.4': 'Screen fits your window',
  'team.t': 'Share machines with your team', 'team.d': 'Give teammates their own access to a server, decide who can watch and who can control, and revoke it in one click.',
  'team.owner': 'Owner', 'team.admin': 'Admin', 'team.member': 'Member',
  'works.title': 'Works with any agent', 'works.1': 'Computer-use agents', 'works.2': 'Browser automation', 'works.3': 'Coding agents', 'works.4': 'Scripts and cron jobs', 'works.5': 'GPU training boxes',
  'spd.kicker': 'Readouts', 'spd.t1': 'Where the speed', 'spd.t2': 'comes from',
  's1.t': 'Pointer drawn locally', 's1.d': 'The cursor never waits for the network, however far the server is.',
  's2.t': 'Direct peer-to-peer route', 's2.d': 'Video goes straight from your server to your browser. No vendor relay in between.', 's2.u': 'hops',
  's3.t': 'UDP transport', 's3.d': "One lost packet doesn't freeze the frames behind it, unlike TCP-based remote desktops.",
  's4.t': 'Smooth video', 's4.d': 'Up to 60 frames a second in H.264, with hardware encoding where your server has it.',
  's5.t': 'Setup', 's5.d': 'Install the agent, open the link, done. No ports, no VPN, no client.', 's5.u': 'command',
  'st.kicker': 'Get started', 'st.title': 'Three steps to your desktop',
  'st.1.t': 'Install on your server', 'st.1.d': 'One command. The agent only connects outward, so no ports open.',
  'st.2.t': 'Open the link', 'st.2.d': 'The link carries your secret key. Keep it like a password.',
  'st.3.t': 'Drive, delegate, share', 'st.3.d': 'Use the desktop yourself, hand it to an AI agent, or invite your team.',
  copy: 'Copy', copied: 'Copied',
  'tr.1.t': 'End-to-end encrypted', 'tr.1.d': 'The key lives after the # in your link and never reaches our servers.',
  'tr.2.t': 'No open ports', 'tr.2.d': 'The agent dials out. Nothing on your server listens to the internet.',
  'tr.3.t': 'Your own machine', 'tr.3.d': 'Your server, your data. We only help the two ends find each other.',
  'tr.4.t': 'Open source', 'tr.4.d': 'AGPLv3. Read every line, or host the whole service yourself.',
  'pr.kicker': 'Pricing', 'pr.t1': 'Free while', 'pr.t2': 'in beta',
  'pr.a.name': 'Hosted', 'pr.a.price': 'Free', 'pr.a.note': 'during the beta', 'pr.a.1': 'We run the connection service, nothing to set up', 'pr.a.2': 'Unlimited machines', 'pr.a.3': 'End-to-end encrypted, video never touches us', 'pr.a.cta': 'Start in one command',
  'pr.b.name': 'Self-hosted', 'pr.b.price': 'Free', 'pr.b.note': 'forever, AGPLv3', 'pr.b.1': 'Run the whole service on your own servers', 'pr.b.2': 'Fully open source: read it, change it', 'pr.b.3': 'Community support', 'pr.b.cta': 'Star on GitHub',
  'faq.title': 'Questions',
  'faq.1.q': 'How fast is it, really?', 'faq.1.a': "Your pointer moves with zero network delay because it's drawn on your side. Everything else is limited by the distance to your server: the closer it is, the more it feels local.",
  'faq.2.q': 'Which AI agents work with it?', 'faq.2.a': 'Any agent that works with a desktop or a shell. rdesk gives you a live view of that machine and lets you take over at any moment.',
  'faq.3.q': 'Is it free?', 'faq.3.a': 'Yes, during the beta. The code is open source under AGPLv3, so you can always host it yourself.',
  'faq.4.q': 'Does my screen pass through your servers?', 'faq.4.a': 'No. Our servers only set up the connection, a few kilobytes. Video flows directly between your server and your browser.',
  'faq.5.q': 'What does my machine need?', 'faq.5.a': 'Linux with an X11 desktop, or Windows 10 and later. For Linux servers without a screen, the installer sets up a lightweight desktop.',
  'final.kicker': 'One command away', 'final.title': 'Stop waiting on your remote.',
  footer: 'rdesk · Open source under AGPLv3',
};
type Key = keyof typeof EN;

const ZH: Partial<Record<Key, string>> = {
  'nav.features': '功能', 'nav.speed': '速度', 'nav.pricing': '价格', 'nav.start': '开始使用', 'nav.help': '帮助',
  'auth.login': '登录', 'auth.signup': '注册',
  'hero.kicker': '开源 · 测试期免费',
  'hero.t1': '远程，', 'hero.t2': '快得像本地。',
  'hero.lede': '让 AI 操控你的服务器，在浏览器里直接打开任何远程桌面，还能和团队共享机器。WebRTC 直连，鼠标零延迟，最高每秒 60 帧。',
  'hero.live': '直播中 · build-server-02',
  'cta.start': '一条命令开始', 'cta.gh': '在 GitHub 上查看',
  'p.ai': 'AI 操控', 'p.desk': '远程桌面', 'p.team': '团队共享',
  'r.ptr': '指针延迟', 'r.fps': '帧率', 'r.route': '路径', 'r.transport': '传输', 'r.ports': '开放端口', 'r.crypto': '加密',
  'race.kicker': '指针竞速 · 动一动鼠标', 'race.title': '你的指针，从不等待。',
  'race.lede': '两条赛道共用你的鼠标：一条在你这边直接绘制指针，另一条要等服务器把画面传回来。',
  'race.rtt': '服务器往返延迟', 'race.local': '指针在本地绘制', 'race.slowName': '指针画在视频里',
  'pil.kicker': '服务器上装一个 agent，三种用法', 'pil.t1': 'AI、桌面、团队。', 'pil.t2': '全都快。',
  'ai.t': '让 AI 操控你的服务器', 'ai.d': '让你的 agent 直接操作真实的桌面和终端。每一步都能实时看到，想接手随时接手。', 'ai.you': '你 › 接手',
  'desk.t': '任何桌面，浏览器即开', 'desk.d': '打开链接，就进入服务器的完整桌面。眼前的电脑什么都不用装。',
  'desk.1': '本地指针，零延迟', 'desk.2': '剪贴板双向同步', 'desk.3': '拖入文件即可上传', 'desk.4': '画面自动适配窗口',
  'team.t': '和团队共享机器', 'team.d': '给队友分配各自的访问权限，决定谁只能看、谁能操作，一键即可收回。',
  'team.owner': '所有者', 'team.admin': '管理员', 'team.member': '成员',
  'works.title': '适配各种 agent', 'works.1': 'Computer-use 智能体', 'works.2': '浏览器自动化', 'works.3': '编程 agent', 'works.4': '脚本与定时任务', 'works.5': 'GPU 训练机',
  'spd.kicker': '读数', 'spd.t1': '快，', 'spd.t2': '快在哪里',
  's1.t': '指针在本地绘制', 's1.d': '无论服务器多远，鼠标都不用等网络。',
  's2.t': '点对点直连', 's2.d': '画面从你的服务器直接传到浏览器，中间没有厂商的中转。', 's2.u': '跳',
  's3.t': 'UDP 传输', 's3.d': '丢一个包不会卡住后面的画面，基于 TCP 的远程桌面做不到这一点。',
  's4.t': '流畅画面', 's4.d': 'H.264 编码，最高每秒 60 帧，服务器支持时使用硬件编码。',
  's5.t': '安装', 's5.d': '装好 agent，打开链接，完成。不用开端口，不用 VPN，不用客户端。', 's5.u': '条命令',
  'st.kicker': '开始使用', 'st.title': '三步打开你的桌面',
  'st.1.t': '在服务器上安装', 'st.1.d': '一条命令。agent 只向外连接，不用开放任何端口。',
  'st.2.t': '打开链接', 'st.2.d': '链接里带着你的密钥，请像密码一样保管。',
  'st.3.t': '自己用、交给 AI、或共享', 'st.3.d': '自己操作桌面，交给 AI agent 去干活，或者邀请团队一起用。',
  copy: '复制', copied: '已复制',
  'tr.1.t': '端到端加密', 'tr.1.d': '密钥在链接 # 号后面，永远不会到达我们的服务器。',
  'tr.2.t': '零开放端口', 'tr.2.d': 'agent 主动向外连接，服务器上没有任何对外监听的端口。',
  'tr.3.t': '你自己的机器', 'tr.3.d': '服务器和数据都是你的，我们只负责让两端找到彼此。',
  'tr.4.t': '开源', 'tr.4.d': 'AGPLv3。每一行代码都能审阅，也可以完全自己部署。',
  'pr.kicker': '价格', 'pr.t1': '测试期', 'pr.t2': '全部免费',
  'pr.a.name': '托管版', 'pr.a.price': '免费', 'pr.a.note': '测试期间', 'pr.a.1': '我们托管连接服务，开箱即用', 'pr.a.2': '设备数量不限', 'pr.a.3': '端到端加密，画面不经过我们', 'pr.a.cta': '一条命令开始',
  'pr.b.name': '自部署', 'pr.b.price': '免费', 'pr.b.note': '永久，AGPLv3', 'pr.b.1': '整套服务部署在你自己的服务器上', 'pr.b.2': '代码完全开源，可审阅、可修改', 'pr.b.3': '社区支持', 'pr.b.cta': '在 GitHub 上查看',
  'faq.title': '常见问题',
  'faq.1.q': '到底有多快？', 'faq.1.a': '鼠标指针在你这边绘制，完全没有网络延迟。其余操作的速度取决于你和服务器之间的距离：离得越近，越像在本地。',
  'faq.2.q': '支持哪些 AI agent？', 'faq.2.a': '任何操作桌面或终端的 agent 都可以。rdesk 让你实时看到那台机器，并随时接手。',
  'faq.3.q': '免费吗？', 'faq.3.a': '测试期间免费。代码以 AGPLv3 开源，你随时可以自己部署。',
  'faq.4.q': '我的画面会经过你们的服务器吗？', 'faq.4.a': '不会。我们的服务器只负责建立连接，只有几 KB 数据。画面在你的服务器和浏览器之间直接传输。',
  'faq.5.q': '我的机器需要什么条件？', 'faq.5.a': '带 X11 桌面的 Linux，或 Windows 10 及以上。没有显示器的 Linux 服务器，安装程序会装好一个轻量桌面。',
  'final.kicker': '只差一条命令', 'final.title': '别再等你的远程桌面了。',
  footer: 'rdesk · 以 AGPLv3 开源',
};

type Lang = 'en' | 'zh';
const LANG_KEY = 'rdesk.lang';

function initialLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'en' || saved === 'zh') return saved;
  } catch {
    // storage blocked
  }
  return navigator.language.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

/** The landing page's language, shared with the login and sign-up pages. */
export function useLang() {
  const [lang, setLang] = useState<Lang>(initialLang);
  useEffect(() => {
    try {
      localStorage.setItem(LANG_KEY, lang);
    } catch {
      // storage blocked
    }
  }, [lang]);
  const t = (k: Key) => (lang === 'zh' ? (ZH[k] ?? EN[k]) : EN[k]);
  return { lang, setLang, t };
}

const icon = (d: string) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);

/** A remote desktop in viewfinder brackets: an agent at work, the toolbar and a live latency readout. */
export function HeroScreen({ caption }: { caption?: string }) {
  return (
    <div>
      <div className="vf" aria-hidden>
        <i />
        <i />
        <i />
        <i />
        <div className="screen">
          <div className="desk">
            <div className="win">
              <div className="win-bar">
                <b />
                <b />
                <b />
                &nbsp;agent@build-02: ~
              </div>
              <div className="term">
                <div>
                  <span className="p">$</span> agent run deploy --prod
                </div>
                <div>
                  <span className="ok">✓</span> tests passed <span className="p">(412)</span>
                </div>
                <div>
                  <span className="ok">✓</span> image pushed
                </div>
                <div>
                  <span className="p">›</span> waiting for approval…
                </div>
                <div>
                  <span className="p">$</span> <span className="cur" />
                </div>
              </div>
            </div>
            <div className="win">
              <div className="win-bar">
                <b />
                <b />
                <b />
                &nbsp;gpu · 24 h
              </div>
              <div className="chart">
                <div className="bars">
                  {[30, 46, 38, 72, 58, 88, 64, 50, 80, 42].map((h, i) => (
                    <span key={i} className={[3, 5, 8].includes(i) ? 'hi' : ''} style={{ height: `${h}%` }} />
                  ))}
                </div>
                <div style={{ font: '0.62rem var(--font-mono)', color: 'var(--v-muted)' }}>util 71% · 62 °C</div>
              </div>
            </div>
          </div>
          <div className="rtool">
            <span className="ib">{icon('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5')}</span>
            <span className="ib">{icon('M12 16V4M7 9l5-5 5 5M4 20h16')}</span>
            <span className="ib">{icon('M5 6h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM8 14h8')}</span>
            <span className="sep" />
            <span className="lat">
              <span className="dot" />
              <b>38</b> ms
            </span>
          </div>
          <svg className="ptr" viewBox="0 0 22 30">
            <path d="M2 2v23l6-5.7 4 9 3.7-1.6-4-8.8H20z" fill="#fff" stroke="#000" strokeWidth="1.6" strokeLinejoin="round" />
          </svg>
        </div>
      </div>
      {caption && (
        <div className="vf-caption">
          <span className="live">
            <span className="dot" />
            {caption}
          </span>
          <span>1920×1080 · 60 fps · P2P</span>
        </div>
      )}
    </div>
  );
}

function CopyCommand({ text, t }: { text: string; t: (k: Key) => string }) {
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
function PointerRace({ t }: { t: (k: Key) => string }) {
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
          <div>
            <span className="label">{t('race.kicker')}</span>
            <h2>{t('race.title')}</h2>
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
              <span className="lane-name">
                <span className="dot" />
                rdesk
              </span>
              <span className="lane-time">0 ms</span>
            </div>
            <div className="pad" ref={fastPad}>
              <span className="chip">{t('race.local')}</span>
              <svg className="cursor" ref={curFast} viewBox="0 0 22 30" aria-hidden>
                {cursor('#ffffff')}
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
                {cursor('#9aa1ae')}
              </svg>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function LangSwitch({ lang, setLang }: { lang: Lang; setLang: (l: Lang) => void }) {
  return (
    <div className="lang" role="group" aria-label="Language">
      <button type="button" aria-pressed={lang === 'en'} onClick={() => setLang('en')}>
        EN
      </button>
      <button type="button" aria-pressed={lang === 'zh'} onClick={() => setLang('zh')}>
        中文
      </button>
    </div>
  );
}

export default function Landing() {
  const { lang, setLang, t } = useLang();

  useEffect(() => {
    document.title = 'rdesk · Remote that feels local';
  }, []);

  return (
    <div className="landing" lang={lang === 'zh' ? 'zh-CN' : 'en'}>
      <header className="top">
        <div className="wrap">
          <a className="brand" href="#top" aria-label="rdesk">
            <LogoMark className="size-6" />
            rdesk
          </a>
          <nav className="links" aria-label="Sections">
            <a href="#features">{t('nav.features')}</a>
            <a href="#speed">{t('nav.speed')}</a>
            <a href="#pricing">{t('nav.pricing')}</a>
            <a href="#start">{t('nav.start')}</a>
            <a href={REPO}>GitHub</a>
          </nav>
          <LangSwitch lang={lang} setLang={setLang} />
          <div className="auth">
            <Link className="btn ghost sm" to="/login">
              {t('auth.login')}
            </Link>
            <Link className="btn primary sm" to="/signup">
              {t('auth.signup')}
            </Link>
          </div>
        </div>
      </header>

      <main id="top">
        <div className="wrap hero">
          <div className="hero-copy">
            <span className="label">{t('hero.kicker')}</span>
            <h1>
              {t('hero.t1')} {t('hero.t2')}
            </h1>
            <p className="lede">{t('hero.lede')}</p>
            <div className="ctas">
              <a className="btn primary" href="#start">
                {t('cta.start')}
              </a>
              <a className="btn secondary" href={REPO}>
                {t('cta.gh')}
              </a>
            </div>
            <div className="tags">
              <span>{t('p.ai')}</span>
              <span>{t('p.desk')}</span>
              <span>{t('p.team')}</span>
            </div>
          </div>
          <HeroScreen caption={t('hero.live')} />
        </div>

        <div className="strip" aria-label="At a glance">
          <div className="wrap">
            <div className="readout">
              <span className="label">{t('r.ptr')}</span>
              <b>
                0<small>ms</small>
              </b>
            </div>
            <div className="readout">
              <span className="label">{t('r.fps')}</span>
              <b>
                60<small>fps</small>
              </b>
            </div>
            <div className="readout">
              <span className="label">{t('r.route')}</span>
              <b>P2P</b>
            </div>
            <div className="readout">
              <span className="label">{t('r.transport')}</span>
              <b>UDP</b>
            </div>
            <div className="readout">
              <span className="label">{t('r.ports')}</span>
              <b>0</b>
            </div>
            <div className="readout">
              <span className="label">{t('r.crypto')}</span>
              <b>E2E</b>
            </div>
          </div>
        </div>

        <PointerRace t={t} />

        <section id="features">
          <div className="wrap">
            <div className="sec-head">
              <span className="label">{t('pil.kicker')}</span>
              <h2>
                {t('pil.t1')} {t('pil.t2')}
              </h2>
            </div>
            <div className="pillars">
              <div className="pane pillar">
                <span className="icon-box">{icon('M6 7h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM12 3v4M9 12h.01M15 12h.01M9 16h6')}</span>
                <h3>{t('ai.t')}</h3>
                <p>{t('ai.d')}</p>
                <div className="shot">
                  <span className="who">agent</span> › open browser
                  <br />
                  <span className="who">agent</span> › click "Deploy"
                  <br />
                  <span className="who">agent</span> › type "deploy --prod"
                  <br />
                  <span className="you">{t('ai.you')}</span>
                </div>
              </div>
              <div className="pane pillar">
                <span className="icon-box">{icon('M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5')}</span>
                <h3>{t('desk.t')}</h3>
                <p>{t('desk.d')}</p>
                <ul>
                  <li>{t('desk.1')}</li>
                  <li>{t('desk.2')}</li>
                  <li>{t('desk.3')}</li>
                  <li>{t('desk.4')}</li>
                </ul>
              </div>
              <div className="pane pillar">
                <span className="icon-box">{icon('M9 5a3 3 0 1 1 0 6 3 3 0 0 1 0-6zM3 20a6 6 0 0 1 12 0M16 5a3 3 0 0 1 0 6M21 20a6 6 0 0 0-4-5.7')}</span>
                <h3>{t('team.t')}</h3>
                <p>{t('team.d')}</p>
                <div className="people" aria-hidden>
                  {(
                    [
                      ['AL', 'Alex', 'team.owner'],
                      ['MK', 'Mika', 'team.admin'],
                      ['JS', 'Jun', 'team.member'],
                    ] as const
                  ).map(([i, n, r]) => (
                    <div key={i} className="person">
                      <span className="av">{i}</span>
                      {n}
                      <span className="role">{t(r)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="works">
              <span className="label">{t('works.title')}</span>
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
              <span className="label">{t('spd.kicker')}</span>
              <h2>
                {t('spd.t1')} {t('spd.t2')}
              </h2>
            </div>
            <div className="pane sheet">
              {(
                [
                  ['01', 's1', '0', 'ms', true],
                  ['02', 's2', '0', 's2.u', false],
                  ['03', 's3', 'UDP', null, false],
                  ['04', 's4', '60', 'fps', false],
                  ['05', 's5', '1', 's5.u', false],
                ] as const
              ).map(([n, k, v, unit, best]) => (
                <div key={n} className={`sheet-row${best ? ' best' : ''}`}>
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
              <span className="label">{t('st.kicker')}</span>
              <h2>{t('st.title')}</h2>
            </div>
            <ol className="steps">
              {(['st.1', 'st.2', 'st.3'] as const).map((k) => (
                <li key={k} className="pane">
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
              <span className="label">{t('pr.kicker')}</span>
              <h2>
                {t('pr.t1')} {t('pr.t2')}
              </h2>
            </div>
            <div className="plans">
              <div className="pane plan hot">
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
                <a className="btn primary" href="#start">
                  {t('pr.a.cta')}
                </a>
              </div>
              <div className="pane plan">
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
                <a className="btn secondary" href={REPO}>
                  {t('pr.b.cta')}
                </a>
              </div>
            </div>
          </div>
        </section>

        <section id="faq" className="tight">
          <div className="wrap faq">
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
            <span className="label">{t('final.kicker')}</span>
            <h2>{t('final.title')}</h2>
            <CopyCommand text={INSTALL} t={t} />
            <a className="btn secondary" href={REPO}>
              {t('cta.gh')}
            </a>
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
