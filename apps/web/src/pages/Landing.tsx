import { type RefObject, useEffect, useRef, useState } from 'react';
import { OFFER_END, offerDay } from '@/lib/offer';
import { Link } from 'react-router';
import { fmt, LANG_LABEL, LANG_TAG, LANGS, type Translate, useLang } from '@/lib/i18n';
import { blogPage, helpPage, pricingPage } from '@/lib/pages';
import { EN, INSTALL, type Key, PLANS, REPO, RU, ZH } from './landing-text';
import './landing.css';

// The public landing page, shown at / to anyone not logged in. Light, rounded
// panels and one safety yellow, like the app; a dark band for the pointer race.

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
