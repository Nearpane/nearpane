import { lazy, Suspense, useEffect, useState } from 'react';
import { Navigate } from 'react-router';
import { api } from '@/lib/api';
import '@/lib/hosted';
import Dashboard from './Dashboard';

// Only a hosted build has landing pages; the open-source build leaves them out of the bundle.
export const Landing = __RDESK_HOSTED__ ? lazy(() => import('./Landing')) : null;
/** The illustrated one, at /new. */
export const LandingArt = __RDESK_HOSTED__ ? lazy(() => import('./LandingArt')) : null;

/** `/`: the dashboard when logged in; otherwise the landing page (hosted build) or the login page. */
export default function Home() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => {
    api('GET', '/api/me').then(
      () => setSignedIn(true),
      () => setSignedIn(false),
    );
  }, []);
  if (signedIn === null) return <div className="min-h-svh bg-background" />;
  if (signedIn) return <Dashboard />;
  if (!Landing) return <Navigate to="/login" replace />;
  return (
    <Suspense fallback={<div className="min-h-svh bg-background" />}>
      <Landing />
    </Suspense>
  );
}
