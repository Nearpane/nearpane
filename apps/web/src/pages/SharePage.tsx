import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { Card, CardContent } from '@/components/ui/card';
import { api } from '@/lib/api';
import { RemoteScreen } from './Remote';

/** /s/<token>: a share link. No account needed; the server vouches for it. */
export default function SharePage() {
  const { token = '' } = useParams();
  const [share, setShare] = useState<{ deviceId: string; name: string } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    api<{ share: { deviceId: string; name: string } }>('GET', `/api/shares/${encodeURIComponent(token)}`).then(
      ({ share }) => {
        setShare(share);
        document.title = `${share.name} · rdesk`;
      },
      (e) => setError((e as Error).message),
    );
  }, [token]);

  if (share) return <RemoteScreen deviceId={share.deviceId} shareToken={token} />;
  return (
    <div className="dark grid min-h-svh place-items-center bg-background p-4 text-foreground">
      <Card className="w-full max-w-md text-center">
        <CardContent className="grid gap-2">
          {error ? (
            <>
              <p className="font-medium text-destructive">Can’t open this link</p>
              <p className="text-sm text-muted-foreground">{error}. Ask whoever sent it for a new one.</p>
            </>
          ) : (
            <p className="flex items-center justify-center gap-2.5 text-sm text-muted-foreground">
              <span className="live-pulse size-2 rounded-full bg-tally" aria-hidden />
              Opening…
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
