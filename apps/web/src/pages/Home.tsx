import { lazy, Suspense } from 'react';
import { Navigate } from 'react-router';
import '@/lib/hosted';
import { useSignedIn } from '@/lib/signed-in';
import Dashboard from './Dashboard';

// Only a hosted build has landing pages; the open-source build leaves them out of the bundle.
export const Landing = __RDESK_HOSTED__ ? lazy(() => import('./Landing')) : null;
/** The illustrated one, at /new. */
export const LandingArt = __RDESK_HOSTED__ ? lazy(() => import('./LandingArt')) : null;

/** `/`: the dashboard when logged in; otherwise the landing page (hosted build) or the login page. */
export default function Home() {
  const signedIn = useSignedIn();
  if (signedIn === null) return <div className="min-h-svh bg-background" />;
  if (signedIn) return <Dashboard />;
  if (!Landing) return <Navigate to="/login" replace />;
  return (
    <Suspense fallback={<div className="min-h-svh bg-background" />}>
      <Landing />
    </Suspense>
  );
}
