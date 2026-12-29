---
title: Troubleshooting
description: What the messages mean, and what to do when a desktop is offline, slow or not listening.
---

## Messages on the connect page {#messages}

| Message | What to do |
|---|---|
| Agent is offline | The machine isn't connected. Check that it is on and online, then [check the install](/help/install/#check) |
| Key mismatch, Wrong key | The link is old. Get the current one with `tabdoor-agent link` |
| Too many failed attempts | A wrong key was used 5 times. Wait 5 minutes, then use a current link |
| No access | The desktop isn't in a workspace of yours, or it accepts [only its connect link](/help/security/#access) |
| Too many people are watching | Five browsers are connected already. Try again once someone leaves |
| Couldn't connect directly | The route is set to *Direct only*, and this network doesn't allow that. Click **Use the automatic route** |
| Opened somewhere else | An older agent shows one browser at a time. Click **Reconnect here** to take it back, and update the agent |
| Signed out | Someone logged out of the remote desktop. **Start a new session** opens a fresh one |
| The remote desktop didn't start | The desktop on that machine ended right away. Look in the [agent's log](/help/install/#check) |
| Invalid link | The link was cut short. Copy all of it, including the part after `#` |
| HTTPS required | The page was opened over `http://`. Use the `https://` address |
| Reconnecting… | The connection dropped, and it retries on its own. If it never gets through, see [It can't connect](#no-connection) |

## The desktop never comes online {#never-online}

- Run `tabdoor-agent status` on the machine. It says whether the agent is running and why it can't connect. More under [Check an install](/help/install/#check).
- The machine must reach {{host}} on port 443. A proxy that blocks WebSockets stops it.
- The token from **Add desktop** works once and expires after an hour. Make a new one if needed.
- A `GLIBC` error on Linux means the system is too old: it needs Debian 12+ or Ubuntu 24.04+.

## It's online, but can't connect {#no-connection}

Then the network between your browser and the machine blocks direct connections. Strict company firewalls and some VPNs do this.

- Try with the VPN off, or from another network such as a phone hotspot.
- Give the machine a public IP or an IPv6 address if you can, and let its *outgoing* UDP through.
- Otherwise it needs [the relay](/help/connect/#route).

## Laggy or blurry picture {#slow}

Click the coloured dot in the toolbar to see how good the connection is.

- **High delay or loss** means the network is the limit. The picture gets softer to keep up, and still text sharpens again within a moment.
- **Try a smaller screen,** 75% or 50%, in the same menu. Or choose what matters more when bandwidth is short: a sharper picture or less delay.
- **Turn off your VPN.** Some of them, such as Cloudflare WARP, damage this kind of traffic.
- **Try the other route.** With a relay available, choose *Through the relay*. If you are on the relay, try *Direct only*: it is sometimes faster.

## The screen doesn't follow my window {#resize-fails}

- Check that **Let the browser resize the remote screen** is on in the desktop's settings.
- With several people watching, only the resize button changes the size.
- On Linux the X server must support it. The desktop that `--desktop` installs does; Xvfb doesn't.
- On Windows, turn on the virtual display in the settings for exact sizes.

## A program doesn't open {#open-elsewhere}

Chrome, Firefox, VS Code and many others run once per user. If one is already open in another session of the same user, such as RDP, starting it again only brings it up over there. The desktop that `--desktop` installs tells you so:

- **Chrome and browsers like it** (Edge, Brave, Chromium, Vivaldi) can be moved: the browser closes there and opens here with its tabs.
- **Anything else** isn't closed for you, so nothing gets lost. Save your work and exit it there, then open it here.

On other desktops, exit the program in the other session first. Disconnecting RDP isn't enough: programs keep running.

## A keyboard shortcut does nothing {#shortcut-missing}

Your browser kept it for itself. Go fullscreen in Chrome or Edge and try again. For Ctrl+Alt+Del, use the button in the toolbar.

If no key works at all, someone else may be in control. Click once they pause, or [take control](/help/connect/#several-viewers).
