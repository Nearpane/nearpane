import { type ComponentType, lazy, Suspense, useEffect, useState } from 'react';
import { Navigate, useLocation } from 'react-router';
import { pathLang, setLang } from '@/lib/i18n';
import '@/lib/hosted';
import { useSignedIn } from '@/lib/signed-in';
import Dashboard from './Dashboard';

// Only a hosted build has a landing page; the open-source build leaves it out of the bundle.
export const Landing = __RDESK_HOSTED__ ? lazy(() => import('./Landing')) : null;

// Whether this browser was signed in last time, so `/` doesn't show the
// landing page on the way to the dashboard. prerender.ts reads it too.
const SIGNED_IN = 'rdesk.signedin';
const wasSignedIn = () => {
  try {
    return localStorage.getItem(SIGNED_IN) === '1';
  } catch {
    return false; // storage blocked
  }
};
const rememberSignedIn = (yes: boolean) => {
  try {
    if (yes) localStorage.setItem(SIGNED_IN, '1');
    else localStorage.removeItem(SIGNED_IN);
  } catch {
    // storage blocked
  }
};

// The landing page, loaded before the first render: set only when the page was
// opened at its address, where the server's HTML already shows it (prerender.ts).
let Opened: ComponentType | null = null;

/** Before the first render: have the landing page ready if that's what this address already shows. */
export async function prepareLanding() {
  if (!__RDESK_HOSTED__ || wasSignedIn()) return;
  if (location.pathname !== '/' && !pathLang(location.pathname)) return;
  Opened = (await import('./Landing')).default;
}

/** `/`, `/zh/` and `/ru/`: the dashboard when logged in; otherwise the landing page (hosted build) or the login page. */
export default function Home() {
  const signedIn = useSignedIn();
  const [First] = useState(() => Opened);
  const urlLang = pathLang(useLocation().pathname);
  useEffect(() => {
    if (signedIn === null) return;
    rememberSignedIn(signedIn);
    // Later visits to `/` (after logging in, say) wait for the answer instead.
    Opened = null;
  }, [signedIn]);
  // Going back to another language's page.
  useEffect(() => {
    if (urlLang) setLang(urlLang, false);
  }, [urlLang]);

  if (signedIn) return urlLang ? <Navigate to="/" replace /> : <Dashboard />;
  if (First) return <First />;
  if (signedIn === null) return <div className="min-h-svh bg-background" />;
  if (!Landing) return <Navigate to="/login" replace />;
  return (
    <Suspense fallback={<div className="min-h-svh bg-background" />}>
      <Landing />
    </Suspense>
  );
}
