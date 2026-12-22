---
title: Introducing rdesk: your Linux server, in a browser tab
description: rdesk gives any Linux server a full desktop you open in a browser tab. No ports to open, no client to install, end-to-end encrypted, and free during the beta.
date: 2026-12-10
category: launch
cover: launch
---

Most servers never get a screen. That's fine until the day you need one: a GUI installer, a browser you need to log in to by hand, a training run with a dashboard that only exists as a window, or an AI agent clicking around a desktop that you'd really like to watch.

On that day the options are all a bit painful. VNC wants an open port or an SSH tunnel, plus a client on every computer you use. Remote support tools are built for helping your parents with their laptop, not for a box in a data centre. Your cloud provider's web console works, slowly, until you need to copy something out of it.

So we built **rdesk**: a full desktop for your server, in a browser tab.

## How it works, from your side

1. **Install the agent on the server.** One command. It's a single file of about 20 MB, and it only ever connects *out*, so there's nothing to open in your firewall or security group.
2. **Open the link.** Your server shows up in the dashboard, and every desktop also has its own connect link. Open either in any modern browser, on any computer. Nothing to install there.
3. **Use it.** Work on the desktop yourself, let a program or an AI agent work while you watch, or share the machine with your team.

That's the whole setup. No VPN, no port forwarding, no client.

## Three things we got right

### Nothing exposed

Your server doesn't listen for anyone. The agent reaches out to us, we introduce it to your browser, and from then on the two talk to each other directly. No port 5900, no 3389, no new firewall rules, nothing for a scanner to find.

### We can't see your screen

The picture is end-to-end encrypted between your server and your browser. The key lives in your link, after the `#`, which browsers never send to a website. We pass messages between the two ends, and that's all: even if our servers were compromised, the attacker could drop your connection, but not watch it or pretend to be you.

### Fast where it counts

The mouse pointer is drawn right there in your browser, so it never waits for the network, even when the server is on another continent. The picture comes straight from your server, not through our servers, and adjusts itself to your connection: sharper when there's room, smoother when the hotel Wi-Fi gets bad. Up to 60 frames per second, with hardware encoding when the server has a GPU.

## Who it's for

- **Developers with servers.** A VPS, a GPU box, a build machine: give it a screen for the jobs a terminal can't do.
- **People running AI agents.** Computer-use agents and browser automation need a real desktop. rdesk lets you watch it live and take the mouse whenever you want.
- **Small teams.** Put a machine in a team workspace, and everyone on the team can open it from their own dashboard.

## What it costs

The hosted version is **free during the beta**: up to 2 desktops, and teams of up to 3 people.

rdesk is also **open source under AGPLv3**. If you'd rather run everything yourself, you can: Docker Compose, Kubernetes or a single install script, free forever.

## What the beta doesn't do yet

We'd rather you hear it from us:

- The server needs Linux with X11 (the installer can set up a light desktop if there is none) and, for now, a public IP or IPv6 address. There is also a Windows agent.
- If a network blocks direct connections, rdesk tells you why and what to change. A relay for those networks is coming later as a paid option, and it won't be able to see your picture either.
- One person views a desktop at a time; opening it elsewhere takes it over.
- No audio yet.

## Try it

It takes about a minute from sign-up to a desktop in your browser. [Create a free account](/signup), add a desktop, and paste one command on your server.

If something is confusing or missing, tell us on [GitHub](https://github.com/Nearpane/nearpane). We read everything, and the beta is exactly the time to change things.
