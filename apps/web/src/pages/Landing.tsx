import { useEffect, useRef, useState } from 'react';
import { LangMenu } from '@/components/LangMenu';
import { Link, useLocation, useNavigate } from 'react-router';
import { OFFER_END, offerDay } from '@/lib/offer';
import { fmt, landingPath, type Lang, LANG_TAG, useLang } from '@/lib/i18n';
import { blogPage, helpPage, pricingPage } from '@/lib/pages';
import { useSignedIn } from '@/lib/signed-in';
import { art } from '../../blog/art.ts';
import { DRAWING, USES } from './landing-art';
import { EN, INSTALL, type Key, PLANS, REPO, RU, ZH } from './landing-text';
import sessionPoster from './landing-session.webp';
import sessionVideo from './landing-session.mp4';
import './landing.css';

// The public landing page, told in drawings after the "落地页 · 插画" design
// board: shown at / to anyone not logged in, and only in a hosted build.

/** Decoration only; the text beside it says what matters. Constant markup, nothing from the user or the network. */
const Pic = ({ svg, className }: { svg: string; className?: string }) => <div className={className ? `drawing ${className}` : 'drawing'} aria-hidden dangerouslySetInnerHTML={{ __html: svg }} />;

const HOUSE = art('selfhost');
const STEP_ART = { 'st.1': art('install'), 'st.2': art('connect'), 'st.3': art('use') };
const PLAN_ART: Record<(typeof PLANS)[number]['id'], string> = { free: art('free'), pro: art('pro'), team: art('crew'), b: art('selfhost') };

const Logo = () => (
  <a className="logo" href="#top" aria-label="Tabdoor">
    <span aria-hidden>›</span>Tabdoor
  </a>
);

/** The slider sets how far the snail, the pointer that waits for the network, gets. */
function Race({ t }: { t: (k: Key) => string }) {
  const [rtt, setRtt] = useState(180);
  return (
    <div className="race">
      <div className="lane">
        <p>
          {t('s1.t')}
          <small>0 ms</small>
        </p>
        <Pic svg={DRAWING.fast} />
      </div>
      <div className="lane" style={{ '--snail': `${850 - rtt * 2.5}px` } as React.CSSProperties}>
        <p>
          {t('race.slowName')}
          <small>{rtt} ms</small>
        </p>
        <Pic svg={DRAWING.slow} />
      </div>
      <label>
        {t('race.rtt')}
        <input type="range" min={20} max={300} step={10} value={rtt} aria-valuetext={`${rtt} ms`} onChange={(e) => setRtt(Number(e.target.value))} />
      </label>
    </div>
  );
}

/** A recorded session. Loads and plays only while on screen, and not by itself for people who asked for less motion. */
function Session({ t }: { t: (k: Key) => string }) {
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  // Paused by hand: scrolling back to it doesn't start it again.
  const held = useRef(typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const v = video.current!;
    const seen = new IntersectionObserver(
      ([e]) => {
        if (!e.isIntersecting) v.pause();
        // Refused (data saver, low power): the picture and the button stay.
        else if (!held.current) v.play().catch(() => {});
      },
      { threshold: 0.35 },
    );
    seen.observe(v);
    return () => seen.disconnect();
  }, []);
  const toggle = () => {
    const v = video.current!;
    held.current = !v.paused;
    if (v.paused) v.play().catch(() => {});
    else v.pause();
  };
  return (
    <figure className="panel shot">
      <div className="bar">
        <i />
        <i />
        <i />
        <button type="button" onClick={toggle}>
          {playing ? t('shot.pause') : t('shot.play')}
        </button>
      </div>
      <video ref={video} src={sessionVideo} poster={sessionPoster} width={1440} height={810} aria-label={t('shot.alt')} muted loop playsInline preload="none" onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} />
    </figure>
  );
}

function CopyCommand({ t }: { t: (k: Key) => string }) {
  const [copied, setCopied] = useState(false);
  const code = useRef<HTMLSpanElement>(null);
  return (
    <div className="cmd">
      <code>
        <i>$ </i>
        <span ref={code}>{INSTALL}</span>
      </code>
      <button
        type="button"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(INSTALL);
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          } catch {
            // No clipboard (plain HTTP, or refused): select it for Ctrl+C.
            getSelection()?.selectAllChildren(code.current!);
          }
        }}
      >
        <span aria-live="polite">{copied ? t('copied') : t('copy')}</span>
      </button>
    </div>
  );
}

export default function Landing() {
  const { lang, setLang, t } = useLang(EN, { zh: ZH, ru: RU });
  const offer = Date.now() < OFFER_END;
  const signedIn = useSignedIn();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  // Each language has its address. /welcome stays put: / and /zh/ would open a signed-in visitor's dashboard.
  const switchLang = (l: Lang) => {
    setLang(l);
    if (pathname !== '/welcome') navigate(landingPath(l));
  };

  const title = t('doc.title');
  useEffect(() => {
    document.title = title.replace(/\u00a0/g, ' ');
  }, [title]);
  // The blog and help pages link to /#start and the like, but a section isn't there yet when the browser looks for it.
  useEffect(() => {
    // Already scrolled: the page was prerendered, and the browser found it.
    if (location.hash && !scrollY) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, []);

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
    <LangMenu lang={lang} onChange={switchLang} label={t('a.lang')} className="lang" />
  );
  const cta = (
    <div className="cta">
      <a className="btn ink lg" href="#start">
        {t('cta.start')}
      </a>
      <a className="btn lg" href={REPO}>
        {t('cta.gh')}
      </a>
    </div>
  );
  /** Between two halves of a sentence. */
  const gap = lang === 'zh' ? '' : ' ';
  // \u200b: where the Chinese headline breaks.
  const headline = [t('hero.t1'), ...t('hero.t2').split('\u200b')];

  return (
    <div className="landing" lang={LANG_TAG[lang]} id="top">
      <div className="hero">
        <header className="wrap">
          <Logo />
          <nav className="links" aria-label={t('a.sections')}>
            {nav}
          </nav>
          <div className="actions">
            {langSwitch}
            <a className="btn plain" href={REPO}>
              GitHub
            </a>
            {signedIn ? (
              <Link className="btn ink" to="/">
                {t('auth.open')}
              </Link>
            ) : (
              <>
                <Link className="btn" to="/login">
                  {t('auth.login')}
                </Link>
                <Link className="btn ink" to="/signup">
                  {t('auth.signup')}
                </Link>
              </>
            )}
          </div>
        </header>
        <section className="wrap intro">
          <p className="status">
            <span className="tag">{t('hero.badge')}</span>
            {t('hero.kicker')}
          </p>
          <h1>
            {headline.map((l) => (
              <span key={l}>{l} </span>
            ))}
          </h1>
          <div className="split">
            <p>{t('hero.lede')}</p>
            {cta}
          </div>
        </section>
        <Pic svg={DRAWING.hero} className="wrap wide" />
        <Pic svg={DRAWING.heroSmall} className="wrap small" />
      </div>

      <main>
        <section className="wrap sec">
          <div className="split head">
            <h2 className="mid">{t('shot.t')}</h2>
            <p className="body">{t('shot.d')}</p>
          </div>
          <Session t={t} />
        </section>

        <section className="wrap sec" id="features">
          <div className="split head">
            <h2>
              <span>{t('pil.t1')} </span>
              <span>{t('pil.t2')}</span>
            </h2>
            <p className="body">{t('pil.side')}</p>
          </div>
          <div className="comic">
            <article className="panel port">
              <Pic svg={DRAWING.port} />
              <div className="txt">
                <h3>{t('port.t')}</h3>
                <p className="body">{t('port.d')}</p>
              </div>
            </article>
            <article className="panel e2e">
              <Pic svg={DRAWING.e2e} />
              <div className="txt">
                <h3>{t('e2e.t')}</h3>
                <p className="body">{t('e2e.d')}</p>
                <p className="body more">
                  <a href={helpPage(lang, 'security/#how-secure')}>{t('e2e.how')}</a>
                  <a href={`${REPO}/tree/main/packages/protocol`}>{t('e2e.spec')}</a>
                </p>
              </div>
            </article>
            <article className="panel net">
              <Pic svg={DRAWING.net} />
              <div className="txt">
                <h3>{t('net.t')}</h3>
                <p className="body">{t('net.d')}</p>
                <ul className="ticks">
                  {(['net.1', 'net.2', 'net.3', 'net.4'] as const).map((k) => (
                    <li key={k}>{t(k)}</li>
                  ))}
                </ul>
              </div>
            </article>
          </div>
        </section>

        <section className="wrap sec">
          <h2 className="mid">{t('works.title')}</h2>
          <ul className="uses">
            {(['works.1', 'works.2', 'works.3', 'works.4', 'works.5'] as const).map((k, i) => (
              <li key={k}>
                <Pic svg={USES[i]} />
                {t(k)}
              </li>
            ))}
          </ul>
        </section>

        <section className="speed" id="speed">
          <div className="wrap">
            <div className="split">
              <h2>
                <span>{t('spd.t1')} </span>
                <span>{t('spd.t2')}</span>
              </h2>
              <p className="body">{t('spd.lede')}</p>
            </div>
            <Race t={t} />
            <div className="specs">
              {(
                [
                  ['s1', '0', 'ms'],
                  ['s2', '0', t('s2.u')],
                  ['s3', 'UDP', ''],
                  ['s4', '60', 'fps'],
                ] as const
              ).map(([k, v, unit]) => (
                <div key={k}>
                  <b>
                    {v}
                    {unit && <small>{unit}</small>}
                  </b>
                  <h3>{t(`${k}.t`)}</h3>
                  <p className="body">{t(`${k}.d`)}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="wrap sec" id="start">
          <div className="split">
            <h2>
              {t('st.t1')}
              {gap}
              {t('st.t2')}
            </h2>
            <p className="body">{t('st.lede')}</p>
          </div>
          <CopyCommand t={t} />
          <ol className="steps">
            {(['st.1', 'st.2', 'st.3'] as const).map((k, i) => (
              <li key={k} className="panel">
                <Pic svg={STEP_ART[k]} />
                <div className="txt">
                  <h3>
                    {i + 1}. {t(`${k}.t`)}
                  </h3>
                  <p className="body">{t(`${k}.d`)}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section className="wrap sec home">
          <Pic svg={HOUSE} />
          <div>
            <h2 className="mid">{t('home.t')}</h2>
            <div className="facts">
              {(['tr.1', 'tr.2', 'tr.3', 'tr.4'] as const).map((k) => (
                <div key={k}>
                  <h3>{t(`${k}.t`)}</h3>
                  <p className="body">{t(`${k}.d`)}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="wrap sec" id="pricing">
          <div className="split head">
            <h2>
              <span>{t('pr.t1')} </span>
              <span>{t('pr.t2')}</span>
            </h2>
            {offer && <p className="body">{t('pr.offer', { date: offerDay(LANG_TAG[lang]) })}</p>}
          </div>
          <div className="plans">
            {PLANS.map((p) => (
              <div key={p.id} className={p.hot ? 'panel plan hot' : 'panel plan'}>
                <Pic svg={PLAN_ART[p.id]} />
                <div className="txt">
                  <div className="name">
                    <h3>{t(`pr.${p.id}.name`)}</h3>
                    {p.hot && <span className="tag">{t(`pr.${p.id}.tag`)}</span>}
                  </div>
                  <p className="price">
                    <b>{t(`pr.${p.id}.price`)}</b>
                    <span>{[p.paid && t('pr.month'), p.note && t(`pr.${p.id}.note`)].filter(Boolean).join(' · ')}</span>
                    {offer && p.paid && <em className="tag">{t('pr.offerTag')}</em>}
                  </p>
                  <ul className="ticks">
                    {p.items.map((n) => (
                      <li key={n}>{t(`pr.${p.id}.${n}` as Key)}</li>
                    ))}
                  </ul>
                  <a className={p.hot ? 'btn ink' : 'btn'} href={p.href}>
                    {t(`pr.${p.id}.cta`)}
                  </a>
                </div>
              </div>
            ))}
          </div>
          <p className="body fine">
            <a href={pricingPage(lang)}>{t('pr.more')}</a>
            <br />
            {t('pr.fine')}
          </p>
        </section>

        <section className="wrap sec faq" id="faq">
          <div>
            <h2>
              {t('faq.t1')}
              {gap}
              {t('faq.t2')}
            </h2>
            <p className="body">{fmt(t('faq.more'), { help: <a href={helpPage(lang)}>{t('faq.help')}</a> })}</p>
            <Pic svg={DRAWING.ask} />
          </div>
          <div className="questions">
            {([1, 2, 3, 4, 5] as const).map((n) => (
              <details key={n} open={n === 1}>
                <summary>{t(`faq.${n}.q`)}</summary>
                <p className="body">{t(`faq.${n}.a`)}</p>
              </details>
            ))}
          </div>
        </section>

        <section className="last">
          <div className="wrap">
            <div>
              <h2>{t('final.title')}</h2>
              {cta}
            </div>
            <Pic svg={DRAWING.last} />
          </div>
        </section>
      </main>

      <footer>
        <div className="wrap">
          <Logo />
          <span>{t('footer')}</span>
          <nav className="links" aria-label={t('a.footer')}>
            <a href={pricingPage(lang)}>{t('nav.pricing')}</a>
            <a href={helpPage(lang)}>{t('nav.help')}</a>
            <a href={blogPage(lang)}>{t('nav.blog')}</a>
            <a href={REPO}>GitHub</a>
            <a href="/legal/terms/">{t('legal.terms')}</a>
            <a href="/legal/privacy/">{t('legal.privacy')}</a>
            <a href="/legal/refunds/">{t('legal.refunds')}</a>
          </nav>
          {langSwitch}
        </div>
      </footer>
    </div>
  );
}
