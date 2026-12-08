import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError, api } from '@/lib/api';
import { rememberWorkspace } from '@/lib/workspace';

interface InviteInfo {
  workspace: string;
  email: string;
  role: string;
  invitedBy: string | null;
  forYou: boolean;
}

export default function Invite() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const [info, setInfo] = useState<InviteInfo | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<InviteInfo>('GET', `/api/invites/${encodeURIComponent(token)}`)
      .then(setInfo)
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) {
          navigate(`/login?next=${encodeURIComponent(`/invite/${token}`)}`, { replace: true });
        } else setError((e as Error).message);
      });
  }, [token, navigate]);

  async function accept() {
    setBusy(true);
    try {
      const { workspaceId } = await api<{ workspaceId: string }>('POST', `/api/invites/${encodeURIComponent(token)}/accept`, {});
      rememberWorkspace(workspaceId);
      navigate('/', { replace: true });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <main className="grid min-h-svh place-items-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Team invite</CardTitle>
          {info && (
            <CardDescription>
              {info.invitedBy ? `${info.invitedBy} invited ` : 'You are invited: '}
              <b>{info.email}</b> to join <b>{info.workspace}</b> as {info.role}.
            </CardDescription>
          )}
        </CardHeader>
        <CardContent>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {info && !info.forYou && !error && (
            <p className="text-sm text-muted-foreground">
              You're logged in with another account. Log out and log in (or sign up) as {info.email} to accept.
            </p>
          )}
        </CardContent>
        <CardFooter className="gap-2">
          {info?.forYou && !error && (
            <Button variant="live" onClick={accept} disabled={busy}>
              Join {info.workspace}
            </Button>
          )}
          <Button variant="outline" asChild>
            <Link to="/">Go to desktops</Link>
          </Button>
        </CardFooter>
      </Card>
    </main>
  );
}
