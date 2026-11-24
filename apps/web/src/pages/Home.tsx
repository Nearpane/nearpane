import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import Dashboard from './Dashboard';
import Landing from './Landing';

/** `/`: the dashboard when logged in, the landing page otherwise. */
export default function Home() {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => {
    api('GET', '/api/me').then(
      () => setSignedIn(true),
      () => setSignedIn(false),
    );
  }, []);
  if (signedIn === null) return <div className="min-h-svh bg-background" />;
  return signedIn ? <Dashboard /> : <Landing />;
}
