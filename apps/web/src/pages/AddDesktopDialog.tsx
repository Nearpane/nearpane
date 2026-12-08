import { Check, Copy } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { api, type Device } from '@/lib/api';

export interface AgentSetup {
  downloads: { platform: string; version: string; commit: string; file: string; size: number; sha256: string; url: string }[];
  /** This server's own CA root (base64 PEM), on private networks. */
  ca: string | null;
}

type Os = 'linux' | 'windows';
const PLATFORM: Record<Os, string> = { linux: 'linux-x86_64', windows: 'windows-x86_64' };

/**
 * One command that downloads the agent from this server, checks it against
 * the SHA-256 the dashboard got over HTTPS, and installs it. Servers with
 * their own CA hand the agent the certificate too; the download then goes
 * over plain HTTP (the machine can't check HTTPS yet), which the hash makes safe.
 */
export function installCommand(os: Os, token: string, setup: AgentSetup | null, headless: boolean) {
  const secure = location.protocol === 'https:';
  const signal = `${secure ? 'wss' : 'ws'}://${location.host}`;
  const dl = setup?.downloads.find((d) => d.platform === PLATFORM[os]);
  const ca = setup?.ca ?? null;
  const base = `${ca || !secure ? 'http' : 'https'}://${location.host}`;
  if (os === 'linux') {
    const install = `sudo ./rdesk-agent install${headless ? ' --desktop' : ''} --signal ${signal}${ca ? ' --ca-file rdesk-ca.crt' : ''} --token ${token}`;
    if (!dl) return `${ca ? `echo ${ca} | base64 -d > rdesk-ca.crt && ` : ''}${install.replace('./rdesk-agent', './rdesk-agent-linux-x86_64')}`;
    return [
      ca ? `echo ${ca} | base64 -d > rdesk-ca.crt` : null,
      `curl -fsSLo rdesk-agent ${base}${dl.url}`,
      `echo "${dl.sha256}  rdesk-agent" | sha256sum -c --quiet`,
      'chmod +x rdesk-agent',
      install,
    ]
      .filter(Boolean)
      .join(' && ');
  }
  const caFile = ca ? `[IO.File]::WriteAllBytes("$PWD\\rdesk-ca.crt", [Convert]::FromBase64String('${ca}')); ` : '';
  const install = `.\\rdesk-agent.exe install --signal ${signal}${ca ? ' --ca-file rdesk-ca.crt' : ''} --token ${token}`;
  if (!dl) return `${caFile}${install}`;
  return [
    "$ErrorActionPreference = 'Stop'; $ProgressPreference = 'SilentlyContinue'",
    'cd $env:TEMP',
    `Invoke-WebRequest ${base}${dl.url} -OutFile rdesk-agent.zip -UseBasicParsing`,
    `if ((Get-FileHash rdesk-agent.zip -Algorithm SHA256).Hash -ne '${dl.sha256}') { throw 'download damaged' }`,
    'Expand-Archive rdesk-agent.zip rdesk-agent -Force',
    'cd rdesk-agent',
    `${caFile}${install}`,
  ].join('; ');
}

function CommandBox({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-start gap-2 rounded-xl bg-[#111113] p-3.5 pl-4 text-[#e8e8ea]">
      <code className="flex-1 break-all whitespace-pre-wrap font-mono text-[12.5px] leading-relaxed">{text}</code>
      <Button
        variant="live"
        size="icon-sm"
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
  const [setup, setSetup] = useState<AgentSetup | null>(null);
  const [headless, setHeadless] = useState(false);

  useEffect(() => {
    if (!open) return;
    setToken('');
    setError('');
    api<{ token: string }>('POST', '/api/enroll-tokens', { workspaceId })
      .then((r) => setToken(r.token))
      .catch((e) => setError((e as Error).message));
    api<AgentSetup>('GET', '/api/agent-setup').then(setSetup, () => setSetup(null));
  }, [open, workspaceId]);

  const offered = (os: Os) => setup?.downloads.find((d) => d.platform === PLATFORM[os]);
  const cmd = (os: Os) => (token ? installCommand(os, token, setup, headless) : 'Creating a token…');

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
                {offered('linux')
                  ? `In a terminal on that machine (downloads agent v${offered('linux')!.version} from this server):`
                  : 'Download rdesk-agent-linux-x86_64 (this server offers no agent yet), then in that folder:'}
              </p>
              <CommandBox text={cmd('linux')} />
              <div className="flex items-center gap-2">
                <Switch id="add-headless" checked={headless} onCheckedChange={setHeadless} />
                <Label htmlFor="add-headless" className="text-xs font-normal">
                  It’s a server without a desktop: install a headless one (Xorg + XFCE)
                </Label>
              </div>
              <p className="text-xs">Already installed? Run it again; it keeps the device and adds it to this workspace.</p>
            </TabsContent>
            <TabsContent value="windows" className="grid gap-2 text-sm text-muted-foreground">
              <p>
                {offered('windows')
                  ? `In PowerShell as Administrator (downloads agent v${offered('windows')!.version} from this server):`
                  : 'Unzip rdesk-agent-windows-x86_64.zip (this server offers no agent yet), then in PowerShell as Administrator, in that folder:'}
              </p>
              <CommandBox text={cmd('windows')} />
              <p className="text-xs">It installs a service that starts with Windows and also shows the lock screen and sign-in.</p>
            </TabsContent>
          </Tabs>
        )}
        {setup?.ca && (
          <p className="text-xs text-muted-foreground">
            This server uses its own certificate authority; the command gives the agent its certificate, and checks the download’s
            fingerprint instead of HTTPS.
          </p>
        )}
        {joined ? (
          <p className="text-sm text-online">✓ {joined.name} joined this workspace.</p>
        ) : (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <span className="live-pulse size-2 rounded-full bg-tally" /> Waiting for the desktop to connect…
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
