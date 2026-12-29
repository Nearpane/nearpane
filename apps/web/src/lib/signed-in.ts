import { useEffect, useState } from 'react';
import { api } from './api';

/** Whether this browser is logged in, as the server says; null until it answers. No answer counts as not logged in. */
export function useSignedIn(): boolean | null {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  useEffect(() => {
    api('GET', '/api/me').then(
      () => setSignedIn(true),
      () => setSignedIn(false),
    );
  }, []);
  return signedIn;
}
