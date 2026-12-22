import { ArrowLeft, Check, Copy, Search } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Logo } from '@/components/Logo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

// The help center: one page, every article on it, so the browser's own
// find works too. Article ids are stable anchors (/help#troubleshooting is
// linked from the connect page).

function C({ children }: { children: ReactNode }) {
  return <code className="rounded bg-muted px-1 py-0.5 font-mono text-[0.85em]">{children}</code>;
}

function Cmd({ children }: { children: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="my-3 flex items-start gap-2 rounded-xl bg-[#111113] p-3.5 pl-4 text-[#e8e8ea]">
      <code className="flex-1 break-all whitespace-pre-wrap font-mono text-xs">{children}</code>
      <Button
        variant="live"
        size="icon-sm"
        aria-label="Copy"
        onClick={async () => {
          await navigator.clipboard.writeText(children).catch(() => {});
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        }}
      >
        {copied ? <Check /> : <Copy />}
      </Button>
    </div>
  );
}

function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded border bg-muted px-1.5 py-0.5 font-mono text-[0.8em]">{children}</kbd>;
}

function Table({ head, rows }: { head: string[]; rows: ReactNode[][] }) {
  return (
    <div className="my-3 overflow-x-auto rounded-lg border">
      <table className="w-full text-left text-sm">
        <thead className="bg-muted/40 text-xs text-muted-foreground">
          <tr>
            {head.map((h) => (
              <th key={h} className="px-3 py-2 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-t align-top">
              {r.map((c, j) => (
                <td key={j} className={j === 0 ? 'px-3 py-2 font-medium whitespace-nowrap' : 'px-3 py-2 text-muted-foreground'}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const signal = () => `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`;

type Article = { id: string; title: string; body: ReactNode };
type Section = { id: string; title: string; articles: Article[] };

function sections(): Section[] {
  return [
    {
      id: 'start',
      title: 'Getting started',
      articles: [
        {
          id: 'what',
          title: 'What rdesk is',
          body: (
            <>
              <p>
                rdesk gives you the desktop of your own computer or server in a browser tab. You install a small agent on that
                machine; it connects <em>out</em> to the service, so the machine needs no open ports, no VPN and no port forwarding.
              </p>
              <p>
                The picture travels over WebRTC, directly between your browser and the machine whenever the network allows it, and
                through a relay otherwise. Keyboard, mouse, clipboard and files go the same way.
              </p>
            </>
          ),
        },
        {
          id: 'first-desktop',
          title: 'Add your first desktop',
          body: (
            <ol className="list-decimal space-y-2 pl-5">
              <li>
                <Link to="/login" className="underline underline-offset-4">
                  Create an account
                </Link>{' '}
                (email and a password of at least 10 characters).
              </li>
              <li>
                On the dashboard, click <strong>Add desktop</strong>. It shows an install command with a one-time token, valid for an
                hour.
              </li>
              <li>
                Download the agent for that machine (<C>rdesk-agent-linux-x86_64</C> or <C>rdesk-agent-windows-x86_64.zip</C>) and
                run the command there. See <a href="#install-linux">Linux</a> or <a href="#install-windows">Windows</a>.
              </li>
              <li>
                The dialog shows <em>✓ … joined this workspace</em> once the machine connects. Click <strong>Connect</strong> on its
                card.
              </li>
            </ol>
          ),
        },
        {
          id: 'requirements',
          title: 'Requirements',
          body: (
            <Table
              head={['', 'Supported']}
              rows={[
                ['Browser', 'A current Chrome, Edge, Firefox or Safari. Chromium browsers can also capture Alt+Tab and the Windows key in fullscreen.'],
                ['Linux machine', <>x86_64, Debian 12+ or Ubuntu 24.04+, an X11 desktop (or none: the installer can add one). Wayland is not supported yet.</>],
                ['Windows machine', 'x86_64, Windows 10 1703+ or Windows Server 2019+. The primary monitor is shared.'],
                ['macOS machine', 'Not supported yet.'],
              ]}
            />
          ),
        },
      ],
    },
    {
      id: 'install',
      title: 'Installing the agent',
      articles: [
        {
          id: 'install-linux',
          title: 'Linux',
          body: (
            <>
              <p>
                The Linux agent is a single file that carries everything it needs. Make it executable and run the command from
                <strong> Add desktop</strong>:
              </p>
              <Cmd>{`chmod +x rdesk-agent-linux-x86_64\nsudo ./rdesk-agent-linux-x86_64 install --desktop --signal ${signal()} --token <token>`}</Cmd>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  <C>--desktop</C> installs a headless desktop (Xorg + XFCE) for servers that have no screen. Leave it out to share
                  the X session that is already running.
                </li>
                <li>
                  The agent runs as a service for the user who ran <C>sudo</C>; use <C>--user name</C> for someone else. It starts
                  with the machine.
                </li>
                <li>
                  Already installed? Run the same command with a new token: the machine keeps its device id and joins your account.
                </li>
              </ul>
              <p>
                <C>rdesk-agent status</C> shows how it is doing (<a href="#check">Checking an install</a>); to remove it, see{' '}
                <a href="#uninstall">Uninstalling</a>.
              </p>
            </>
          ),
        },
        {
          id: 'install-windows',
          title: 'Windows',
          body: (
            <>
              <p>
                Unzip <C>rdesk-agent-windows-x86_64.zip</C>, open PowerShell <strong>as Administrator</strong> in that folder and run
                the command from <strong>Add desktop</strong>:
              </p>
              <Cmd>{`.\\rdesk-agent.exe install --signal ${signal()} --token <token>`}</Cmd>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  It installs to <C>%ProgramFiles%\rdesk</C> and registers the <C>rdesk-agent</C> service, which starts with
                  Windows.
                </li>
                <li>
                  The sign-in and lock screens, UAC prompts and switching users all work remotely. Each of these switches reconnects
                  the browser, which takes a second or two.
                </li>
                <li>
                  Uploaded files go to the signed-in user's Downloads folder. Logs are in <C>%ProgramData%\rdesk\agent.log</C>.
                </li>
              </ul>
              <p>
                To see how it is doing, see <a href="#check">Checking an install</a>; to remove it,{' '}
                <a href="#uninstall">Uninstalling</a>.
              </p>
            </>
          ),
        },
        {
          id: 'private-network',
          title: 'Service on a private network',
          body: (
            <>
              <p>
                If your organisation runs rdesk on its own network with its own certificate authority, every machine and browser
                must trust that CA. Download it from <C>http://&lt;your rdesk host&gt;/rdesk-ca.crt</C> and compare its SHA-256 with
                the one your administrator gives you.
              </p>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  Agents: add <C>--ca-file rdesk-ca.crt</C> to the install command.
                </li>
                <li>Browsers: add it to the system's trusted roots, then restart the browser.</li>
              </ul>
            </>
          ),
        },
        {
          id: 'check',
          title: 'Checking an install',
          body: (
            <>
              <p>
                <C>status</C> says in its first line whether the agent is online, and if not, why. Below that: who is connected, the
                account, and the commands to restart it, read its logs and uninstall it. On Linux:
              </p>
              <Cmd>rdesk-agent status</Cmd>
              <p>On Windows, in PowerShell:</p>
              <Cmd>{'& "$env:ProgramFiles\\rdesk\\rdesk-agent.exe" status'}</Cmd>
              <ul className="list-disc space-y-1 pl-5">
                <li>
                  On Linux, run it as the user the agent was installed for, or with <C>sudo</C>.
                </li>
                <li>
                  If it says the agent isn't running, look at the logs it names, then run <C>rdesk-agent check</C>: that loads the
                  video components and reports anything missing.
                </li>
                <li>
                  If the command is unknown, the agent is older than it. Run the install command again with a current download; the
                  desktop stays the same.
                </li>
              </ul>
            </>
          ),
        },
        {
          id: 'uninstall',
          title: 'Uninstalling',
          body: (
            <>
              <p>Linux:</p>
              <Cmd>sudo rdesk-agent uninstall</Cmd>
              <p>Windows, in an Administrator PowerShell:</p>
              <Cmd>{'& "$env:ProgramFiles\\rdesk\\rdesk-agent.exe" uninstall'}</Cmd>
              <ul className="list-disc space-y-1 pl-5">
                <li>This removes the service, the program, the tray icon and downloaded updates.</li>
                <li>
                  The device id and key are kept, so installing again brings the same desktop back with the same links. Add{' '}
                  <C>--purge</C> to delete them too; the old links then never work again.
                </li>
                <li>The desktop stays in your dashboard, offline, until you remove it there.</li>
                <li>
                  On Linux, the desktop packages that <C>--desktop</C> installed (Xorg, XFCE) stay.
                </li>
              </ul>
            </>
          ),
        },
      ],
    },
    {
      id: 'connect',
      title: 'Connecting',
      articles: [
        {
          id: 'dashboard',
          title: 'From the dashboard',
          body: (
            <>
              <p>Each desktop card shows its status:</p>
              <Table
                head={['Status', 'Meaning']}
                rows={[
                  ['Online', 'The agent is connected and nobody is viewing it.'],
                  ['In use', 'Someone is connected right now. Connecting takes the desktop over from them.'],
                  ['Offline · seen …', 'The agent is not connected: the machine is off, asleep, offline, or the service stopped.'],
                ]}
              />
              <p>Click <strong>Connect</strong>. You stay logged in, so the link to the desktop can be bookmarked.</p>
            </>
          ),
        },
        {
          id: 'link',
          title: 'Connect links',
          body: (
            <>
              <p>
                Every desktop also has a connect link of the form <C>/c/&lt;device id&gt;#k=&lt;key&gt;</C>. It works without an
                account, so treat it like a password. Print it on the machine with:
              </p>
              <Cmd>rdesk-agent link</Cmd>
              <p>
                The key after <C>#</C> is never sent to the server, and the page removes it from the address bar after reading it.
                To make every old link stop working, run <C>rdesk-agent reset-key</C> on the machine.
              </p>
            </>
          ),
        },
        {
          id: 'one-viewer',
          title: 'Several people on one desktop',
          body: (
            <p>
              Up to five browsers can watch a desktop at once, and one of them controls it. Whoever is using it keeps control; once
              they pause for two seconds, the next key, click, scroll or paste from someone else takes it. Moving the mouse never
              does. The clipboard and file transfers go to whoever has control.
            </p>
          ),
        },
      ],
    },
    {
      id: 'using',
      title: 'Using the remote desktop',
      articles: [
        {
          id: 'toolbar',
          title: 'The toolbar',
          body: (
            <>
              <Table
                head={['Button', 'What it does']}
                rows={[
                  ['Fullscreen', 'Fills the screen. In Chromium browsers it also sends Esc, Alt+Tab and the Windows key to the remote.'],
                  ['Fit', 'Resizes the remote screen to this browser window. It also refits on its own when you resize the window.'],
                  ['Ctrl+Alt+Del', 'Windows: the real Ctrl+Alt+Del, for the sign-in screen, lock screen and Task Manager.'],
                  ['Upload', 'Sends files to the Downloads folder on the remote.'],
                  [<>Stats</>, <>Shows latency, frame rate, bitrate, packet loss and whether the connection is direct or relayed. Also <Kbd>Ctrl</Kbd>+<Kbd>Alt</Kbd>+<Kbd>Shift</Kbd>+<Kbd>S</Kbd>.</>],
                ]}
              />
              <p>Drag the toolbar by its grip to move it out of the way; double-click the grip to put it back.</p>
            </>
          ),
        },
        {
          id: 'keyboard',
          title: 'Keyboard and Mac shortcuts',
          body: (
            <ul className="list-disc space-y-1 pl-5">
              <li>
                On a Mac, <Kbd>⌘</Kbd> is sent as <Kbd>Ctrl</Kbd>, so <Kbd>⌘</Kbd>+<Kbd>C</Kbd>/<Kbd>V</Kbd>/<Kbd>X</Kbd>/
                <Kbd>Z</Kbd> do what you expect on Linux and Windows.
              </li>
              <li>
                Shortcuts the browser keeps for itself (close tab, new tab, quit) only reach the remote in fullscreen, in Chromium
                browsers.
              </li>
            </ul>
          ),
        },
        {
          id: 'clipboard',
          title: 'Clipboard',
          body: (
            <p>
              Text and images copy both ways. Copy on one side and paste on the other with the usual shortcut; no permission prompt
              is needed. Images up to 10 MB are supported.
            </p>
          ),
        },
        {
          id: 'files',
          title: 'Files',
          body: (
            <ul className="list-disc space-y-1 pl-5">
              <li>
                <strong>Upload:</strong> drop files anywhere on the page or use the Upload button. They land in <C>~/Downloads</C>{' '}
                (Windows: the user's Downloads folder).
              </li>
              <li>
                <strong>Paste files:</strong> copy files in Finder or Explorer and press <Kbd>Ctrl</Kbd>/<Kbd>⌘</Kbd>+<Kbd>V</Kbd> on
                the remote; they paste as files in its file manager.
              </li>
              <li>
                <strong>Download:</strong> copy files on the remote; the browser offers them for download.
              </li>
              <li>Folders aren't supported yet, and downloads of several gigabytes may fail.</li>
            </ul>
          ),
        },
        {
          id: 'resolution',
          title: 'Screen size',
          body: (
            <p>
              The remote screen follows your browser window, so there are no black bars or scaling. On Linux this needs a desktop that
              can change resolution (the one <C>--desktop</C> installs can). On Windows it picks the largest resolution the display
              offers that fits; signing out restores the usual one. To keep the remote's own size, turn off{' '}
              <em>Let the browser resize the remote screen</em> in the desktop's settings.
            </p>
          ),
        },
      ],
    },
    {
      id: 'settings',
      title: 'Desktop settings',
      articles: [
        {
          id: 'desktop-settings',
          title: 'Video and features',
          body: (
            <>
              <p>
                Click the settings button on a desktop card. Empty fields use the agent's default. Video settings apply from the next
                connection; the switches apply right away.
              </p>
              <Table
                head={['Setting', 'Default', 'Notes']}
                rows={[
                  ['Frame rate', '30', 'Over the internet.'],
                  ['Bitrate cap', '4000 kbps', 'An upper limit; the stream adapts below it to the network.'],
                  ['On a LAN: frame rate', '60', 'Used once the link proves to be a fast local network (the stats then show "(LAN)").'],
                  ['On a LAN: bitrate cap', '20000 kbps', ''],
                  ['Resize, clipboard, file transfer', 'On', 'Turn off what you don\'t want people connecting to be able to do.'],
                ]}
              />
              <p>
                From the same dialog you can rename a desktop, move it to another workspace you manage, or remove it from the
                account. A removed desktop's connect link keeps working.
              </p>
            </>
          ),
        },
        {
          id: 'access',
          title: 'Who can connect',
          body: (
            <>
              <p>This is chosen on the machine itself, not in the dashboard:</p>
              <Table
                head={['Command', 'Who can connect']}
                rows={[
                  [<C>rdesk-agent access account</C>, 'Members of the desktop\'s workspace, from the dashboard, plus anyone with the connect link. The default.'],
                  [<C>rdesk-agent access link-only</C>, 'Only people with the connect link. The dashboard still shows its status, but neither it nor the service can let anyone in.'],
                ]}
              />
              <p>
                <a href="#restart">Restart the agent</a> after changing it.
              </p>
            </>
          ),
        },
      ],
    },
    {
      id: 'teams',
      title: 'Teams',
      articles: [
        {
          id: 'workspaces',
          title: 'Workspaces and roles',
          body: (
            <>
              <p>
                Everyone has a personal workspace. Create a team from the switcher at the top of the dashboard to share desktops with
                others.
              </p>
              <Table
                head={['Role', 'Can']}
                rows={[
                  ['Owner', 'Everything, including deleting the team and changing owners. A team always keeps at least one owner.'],
                  ['Admin', 'Manage members (except owners); add, configure, move and remove desktops.'],
                  ['Member', 'See the team\'s desktops and connect to them.'],
                ]}
              />
            </>
          ),
        },
        {
          id: 'invites',
          title: 'Inviting people',
          body: (
            <>
              <p>
                Open <strong>Members</strong> and invite an email address. rdesk doesn't send email yet, so copy the invite link and
                send it yourself. The link:
              </p>
              <ul className="list-disc space-y-1 pl-5">
                <li>works once, for 7 days;</li>
                <li>only works for the account with that email address (they can create it when they open the link).</li>
              </ul>
              <p>Deleting a team takes its desktops out of the account; their connect links keep working.</p>
            </>
          ),
        },
      ],
    },
    {
      id: 'security',
      title: 'Security',
      articles: [
        {
          id: 'how-secure',
          title: 'How connections are protected',
          body: (
            <ul className="list-disc space-y-1 pl-5">
              <li>Video, input, clipboard and files are encrypted end to end between your browser and the machine (DTLS-SRTP).</li>
              <li>
                Browser and agent prove to <em>each other</em> that they hold the key before anything starts, so someone who
                controls the network or the service in between cannot pose as either side.
              </li>
              <li>After 5 failed attempts in 10 minutes, the agent refuses new ones for 5 minutes.</li>
              <li>
                With <C>link-only</C> access, the service has no way to let anyone in. See <a href="#access">Who can connect</a>.
              </li>
            </ul>
          ),
        },
        {
          id: 'leaked-link',
          title: 'A connect link leaked',
          body: (
            <>
              <p>
                Run this on the machine, then <a href="#restart">restart the agent</a>. Every old link stops working, and it prints
                the new one:
              </p>
              <Cmd>rdesk-agent reset-key</Cmd>
              <p>Dashboard access is not affected.</p>
            </>
          ),
        },
      ],
    },
    {
      id: 'troubleshooting',
      title: 'Troubleshooting',
      articles: [
        {
          id: 'messages',
          title: 'Messages on the connect page',
          body: (
            <Table
              head={['Message', 'What to do']}
              rows={[
                ['Agent is offline', <>The machine isn't connected to the service. Check that it is on and online, and that the service runs (<a href="#check">Checking an install</a>).</>],
                ['Key mismatch / Wrong key', <>The link is old: the key was reset or the agent reinstalled with a new one. Get the current link with <C>rdesk-agent link</C>.</>],
                ['Too many failed attempts', 'Someone used a wrong key 5 times. Wait 5 minutes, then use a correct link.'],
                ['No access', <>Your account can't open this desktop from the dashboard: it isn't in a workspace of yours, or it's set to <C>link-only</C>. Use its connect link.</>],
                ['Too many people are watching', 'Five browsers already show this desktop. Try again once someone leaves.'],
                ['Opened somewhere else', 'Another tab or person connected, and the agent on that machine is an older one that shows one browser at a time. Update it.'],
                ['Signed out', <>Someone logged out of the remote desktop. Click <strong>Start a new session</strong> to open a fresh one (Linux desktops the agent starts itself).</>],
                ['Invalid link', <>The link was cut short. Copy all of it, including the part after <C>#</C>.</>],
                ['HTTPS required', 'The page was opened over plain http://. Use the https:// address.'],
                ['Reconnecting…', 'The connection dropped; it retries on its own. On Windows this also happens briefly when the screen switches to the sign-in or UAC screen.'],
              ]}
            />
          ),
        },
        {
          id: 'never-online',
          title: 'The desktop never comes online',
          body: (
            <ul className="list-disc space-y-1 pl-5">
              <li>
                Run <C>rdesk-agent status</C> on the machine: it says whether the agent is running and why it can't connect. Then{' '}
                <C>rdesk-agent check</C>, which names any missing component. See <a href="#check">Checking an install</a>.
              </li>
              <li>The machine must reach the service's address on port 443 (outbound). A proxy that blocks WebSockets will stop it.</li>
              <li>The token from <strong>Add desktop</strong> expires after an hour and works once. Make a new one if needed.</li>
              <li>
                Linux: the single-file agent needs Debian 12+ or Ubuntu 24.04+; on older systems it fails to start with a{' '}
                <C>GLIBC</C> error.
              </li>
            </ul>
          ),
        },
        {
          id: 'slow',
          title: 'Laggy, blurry or stuttering picture',
          body: (
            <>
              <p>
                Open the stats (<Kbd>Ctrl</Kbd>+<Kbd>Alt</Kbd>+<Kbd>Shift</Kbd>+<Kbd>S</Kbd>). High RTT or loss means the network
                path is the limit; the stream lowers its bitrate to keep latency down, which makes moving images softer. Still text
                sharpens within half a second.
              </p>
              <ul className="list-disc space-y-1 pl-5">
                <li>The stats show whether media goes <em>direct</em> or via the <em>relay</em>. Direct is usually faster.</li>
                <li>
                  VPNs (for example Cloudflare WARP) often damage UDP traffic. Try with the VPN off. Adding <C>?relay=1</C> before
                  the <C>#</C> of a connect link forces the relay, which can help on such networks.
                </li>
                <li>Lowering the frame rate in the desktop's settings leaves more bitrate per frame.</li>
              </ul>
            </>
          ),
        },
        {
          id: 'resize-fails',
          title: "The remote screen doesn't follow my window",
          body: (
            <p>
              Check that <em>Let the browser resize the remote screen</em> is on. On Linux the X server must support resolution
              changes: the desktop installed with <C>--desktop</C> does, a virtual framebuffer (Xvfb) doesn't. Physical monitors on
              Windows offer only a few sizes, so the closest fit is used.
            </p>
          ),
        },
        {
          id: 'shortcut-missing',
          title: 'A keyboard shortcut does nothing on the remote',
          body: (
            <p>
              The browser kept it. Go fullscreen in Chrome or Edge and try again; there the page can capture Alt+Tab, the Windows key
              and tab shortcuts. On Windows, use the Ctrl+Alt+Del button rather than the keys.
            </p>
          ),
        },
      ],
    },
    {
      id: 'reference',
      title: 'Reference',
      articles: [
        {
          id: 'commands',
          title: 'Agent commands',
          body: (
            <>
              <p>
                On Linux, run them as the user the agent was installed for (<C>install</C> and <C>uninstall</C> with{' '}
                <C>sudo</C>). On Windows, run them in an Administrator PowerShell, with the program's full path:{' '}
                <C>{'& "$env:ProgramFiles\\rdesk\\rdesk-agent.exe"'}</C>.
              </p>
              <Table
                head={['Command', 'What it does']}
                rows={[
                  [<C>install</C>, 'Install the service, create the device id and key, print the connect link.'],
                  [<C>status</C>, 'Show whether the agent is online, why not, and who is connected. --json for scripts.'],
                  [<C>uninstall</C>, 'Remove the agent; the device id and key are kept.'],
                  [<C>uninstall --purge</C>, 'Remove the agent, its device id and its key.'],
                  [<C>link</C>, 'Print the connect link.'],
                  [<C>reset-key</C>, 'New key; old links stop working (restart afterwards).'],
                  [<C>enroll &lt;token&gt;</C>, 'Add this desktop to an account (restart afterwards).'],
                  [<C>access account|link-only</C>, 'Choose who can connect (restart afterwards).'],
                  [<C>trust-ca &lt;file&gt;</C>, 'Trust a private service\'s CA certificate (restart afterwards).'],
                  [<C>check</C>, 'Check that every video component loads.'],
                ]}
              />
            </>
          ),
        },
        {
          id: 'restart',
          title: 'Restarting the agent',
          body: (
            <>
              <p>Linux (replace <C>alice</C> with the user it was installed for):</p>
              <Cmd>sudo systemctl restart rdesk-agent@alice</Cmd>
              <p>Windows, in an Administrator PowerShell:</p>
              <Cmd>Restart-Service rdesk-agent</Cmd>
            </>
          ),
        },
        {
          id: 'limits',
          title: 'Current limits',
          body: (
            <ul className="list-disc space-y-1 pl-5">
              <li>Linux needs X11; Wayland and macOS machines are not supported yet.</li>
              <li>Windows shares the primary monitor only.</li>
              <li>At most five browsers on one desktop at a time.</li>
              <li>Files: no folders; very large downloads may fail.</li>
              <li>Invites are not emailed; you pass the link on.</li>
            </ul>
          ),
        },
      ],
    },
  ];
}

export default function Help() {
  const data = useMemo(sections, []);
  const [query, setQuery] = useState('');
  const [texts, setTexts] = useState<Record<string, string>>({});
  const refs = useRef<Record<string, HTMLElement | null>>({});

  // Index the rendered text once, for search.
  useEffect(() => {
    const t: Record<string, string> = {};
    for (const [id, el] of Object.entries(refs.current)) if (el) t[id] = el.textContent?.toLowerCase() ?? '';
    setTexts(t);
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  }, []);

  const q = query.trim().toLowerCase();
  const words = q.split(/\s+/).filter(Boolean);
  const matches = (a: Article) => !words.length || words.every((w) => (texts[a.id] ?? a.title.toLowerCase()).includes(w));
  const visible = data.map((s) => ({ ...s, articles: s.articles.filter(matches) })).filter((s) => s.articles.length);

  return (
    <div className="min-h-svh bg-background">
      <header className="sticky top-0 z-10 flex h-16 items-center gap-3 border-b border-line bg-surface/85 px-5 backdrop-blur-md sm:px-8">
        <Link to="/" aria-label="rdesk">
          <Logo />
        </Link>
        <span className="text-muted-foreground">Help</span>
        <span className="flex-1" />
        <Button variant="ghost" size="sm" asChild>
          <Link to="/">
            <ArrowLeft /> Dashboard
          </Link>
        </Button>
      </header>

      <div className="mx-auto flex max-w-5xl gap-10 px-5 py-8">
        <nav aria-label="Help topics" className="sticky top-20 hidden h-fit w-52 shrink-0 text-sm md:block">
          <ul className="grid gap-3">
            {data.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} className="font-medium hover:underline">
                  {s.title}
                </a>
                <ul className="mt-1 grid gap-1 border-l pl-3">
                  {s.articles.map((a) => (
                    <li key={a.id}>
                      <a href={`#${a.id}`} className="text-muted-foreground hover:text-foreground">
                        {a.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </nav>

        <main className="min-w-0 flex-1">
          <h1 className="display text-[30px] sm:text-[34px]">Help center</h1>
          <p className="mt-1 text-muted-foreground">Install the agent, connect, and fix what gets in the way.</p>
          <div className="relative mt-5">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              placeholder="Search help (e.g. offline, clipboard, Mac)"
              aria-label="Search help"
              className="pl-9"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          {q && !visible.length && <p className="mt-8 text-muted-foreground">Nothing matches “{query}”.</p>}

          {/* Everything stays mounted (hidden when filtered out) so search can read the text. */}
          {data.map((s) => {
            const shown = visible.find((v) => v.id === s.id);
            return (
              <section key={s.id} id={s.id} hidden={!shown} className="mt-10 scroll-mt-20">
                <h2 className="display border-b border-line pb-2 text-[22px]">{s.title}</h2>
                {s.articles.map((a) => (
                  <article
                    key={a.id}
                    id={a.id}
                    ref={(el) => {
                      refs.current[a.id] = el;
                    }}
                    hidden={!shown?.articles.includes(a)}
                    className="mt-6 scroll-mt-20 text-sm leading-relaxed [&_a]:underline [&_a]:underline-offset-4 [&_p]:my-2"
                  >
                    <h3 className="mb-2 text-base font-medium">
                      <a href={`#${a.id}`} className="no-underline! hover:underline!">
                        {a.title}
                      </a>
                    </h3>
                    {a.body}
                  </article>
                ))}
              </section>
            );
          })}
        </main>
      </div>
    </div>
  );
}
