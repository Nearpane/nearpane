import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, type Device } from '@/lib/api';

function command(os: 'linux' | 'windows', token: string) {
  const signal = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;
  return os === 'linux'
    ? `sudo ./rdesk-agent-linux-x86_64 install --desktop --signal ${signal} --token ${token}`
    : `.\\rdesk-agent.exe install --signal ${signal} --token ${token}`;
}

function CommandBox({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2 rounded-lg border bg-muted/40 p-3">
      <code className="flex-1 break-all whitespace-pre-wrap font-mono text-xs">{text}</code>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Copy"
        onClick={async () => {
          await navigator.clipboard.writeText(text).catch(() => {});
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  );
}

export default function AddDesktopDialog({
  open,
  onOpenChange,
  joined,
  workspaceId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** A desktop that joined since the dialog opened. */
  joined?: Device;
  /** Where the new desktop goes. */
  workspaceId: string;
}) {
  const [token, setToken] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setToken('');
    setError('');
    api<{ token: string }>('POST', '/api/enroll-tokens', { workspaceId })
      .then((r) => setToken(r.token))
      .catch((e) => setError((e as Error).message));
  }, [open, workspaceId]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add a desktop</DialogTitle>
          <DialogDescription>Run this on the machine to share. The token works once, for an hour.</DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : (
          <Tabs defaultValue="linux">
            <TabsList>
              <TabsTrigger value="linux">Linux</TabsTrigger>
              <TabsTrigger value="windows">Windows</TabsTrigger>
            </TabsList>
            <TabsContent value="linux" className="grid gap-2 text-sm text-muted-foreground">
              <p>
                Download <code>rdesk-agent-linux-x86_64</code> (nightly release), then:
              </p>
              <CommandBox text={token ? command('linux', token) : 'Creating a token…'} />
              <p className="text-xs">
                <code>--desktop</code> adds a headless desktop for servers without one; leave it out to share an existing X session.
                Already installed? Run the same command; it keeps the device and adds it to your account.
              </p>
            </TabsContent>
            <TabsContent value="windows" className="grid gap-2 text-sm text-muted-foreground">
              <p>
                Unzip <code>rdesk-agent-windows-x86_64.zip</code>, then in PowerShell as Administrator, in that folder:
              </p>
              <CommandBox text={token ? command('windows', token) : 'Creating a token…'} />
            </TabsContent>
          </Tabs>
        )}
        <p className="text-xs text-muted-foreground">
          Server on a private network (installed with <code>--lan</code>)? Add <code>--ca-file rdesk-ca.crt</code>.
        </p>
        {joined ? (
          <p className="text-sm text-emerald-400">✓ {joined.name} joined this workspace.</p>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <span className="size-2 animate-pulse rounded-full bg-primary" /> Waiting for the desktop to connect…
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {joined ? 'Done' : 'Close'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
