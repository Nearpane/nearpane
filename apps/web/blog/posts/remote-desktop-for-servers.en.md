---
title: VNC, RDP, remote support apps or Tabdoor: what to use for a server
description: Four ways to see a Linux server's screen, compared honestly: what each one needs, what it's good at, and where Tabdoor fits, including what it doesn't do yet.
date: 2026-12-10
updated: 2026-12-29
category: guide
cover: compare
---

There are plenty of ways to put a server's screen in front of you. They were built for different jobs, and picking the wrong one is how you end up with an open port you forgot about or a tool that's painful every time you use it.

Here's how the common options compare when the machine is a **server**: a VPS, a GPU box, a build machine, not the laptop of someone you're helping.

## The short version

| | Open port on the server | Install on your computer | Works in a browser | End-to-end encrypted |
|---|---|---|---|---|
| VNC | Yes, or an SSH tunnel | A VNC client | Only with an extra web gateway | Depends on setup |
| RDP / xrdp | Yes, or an SSH tunnel | An RDP client | Only with an extra web gateway | Encrypted to the server |
| Remote support apps | No | Their app, on both ends | Sometimes | Depends on vendor |
| Tabdoor | No | Nothing | Yes | Yes |

## VNC

The classic. It's free, everywhere, and fine on a local network. On a server on the internet it means either opening port 5900 or setting up an SSH tunnel each time, plus installing a client on every computer you use. It runs over TCP, so on a long-distance or lossy connection one lost packet holds up everything behind it.

**Good for:** machines on your own network, people who already have it set up.

## RDP and xrdp

RDP is excellent on Windows, and xrdp brings it to Linux. The trade-offs are similar to VNC: port 3389 or a tunnel, and an RDP client on your side. Setting up a pleasant Linux session through xrdp can take some fiddling.

**Good for:** Windows machines inside a company network.

## Remote support apps

The tools you use to help a relative or a customer. They're easy and need no open ports, but they're built around a person sitting at the other computer: an app on both ends, often an account per machine, and pricing designed for support teams. On a headless server with no one in front of it, they tend to feel like the wrong shape.

**Good for:** helping people with their own computers.

## Tabdoor

Tabdoor is built for the server case. You install one agent on the machine; it only connects out, so there's nothing to open. You open the desktop in a browser tab, on any computer, with nothing to install. The picture is end-to-end encrypted between the server and your browser, so we can't see it. The pointer is drawn in your browser, so it never waits for the network, and the picture goes straight from your server to you.

It also does a few server-shaped things: it sets up a desktop with a virtual screen on machines that have none, it gives every desktop its own connect link, and it lets you put machines in a team workspace.

**Good for:** VPSs and cloud machines, AI agents you want to watch, and small teams sharing servers.

## What Tabdoor doesn't do yet

Better to know now than after you've installed it:

- **Linux needs X11.** Wayland isn't supported yet. Windows works too; macOS (Apple silicon) only has an early build you set up by hand.
- **Some networks block direct connections.** Tabdoor then tells you why and what to change. The relay for those networks is part of the paid plans.
- **One person in control at a time.** Up to five browsers can watch a desktop at once, but not more.

If those are deal-breakers, VNC or RDP over a tunnel is still a solid choice, and we'd rather you use the right tool.

## Try it

Tabdoor is free during the beta, for up to 2 desktops and teams of up to 3, and it's open source if you'd rather host it yourself. [Create an account](/signup) and see your server's desktop in about a minute.
