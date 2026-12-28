---
title: A desktop for your headless VPS, without opening a single port
description: Your VPS has no monitor and no desktop, and you'd rather not open VNC to the internet. Here's how to get a full graphical desktop in a browser tab in about a minute.
date: 2026-12-10
category: guide
cover: vps
---

Most VPS plans come with a terminal and nothing else. That's the right default, until the day you need a window: an installer that only has a GUI, a browser you have to log in to by hand, a desktop app you want to try on Linux, or a tool whose dashboard only exists on screen.

The usual answers all cost something. Installing a VNC server means opening a port, or remembering an SSH tunnel every time. Your provider's web console works, but it's slow, tiny, and copying text out of it is a fight. And none of it works from the laptop you happen to be holding.

Here's the short way.

## What you need

- A Linux VPS: Debian 12 or newer, or Ubuntu 24.04 or newer, on x86_64.
- A network that allows direct connections. A public IP or IPv6 address is enough, and almost every VPS has one.
- A browser. Any current Chrome, Edge, Firefox or Safari.

No monitor, no desktop environment, no open ports, no VPN.

## Set it up

1. **Create a free Tabdoor account** and click **Add desktop**. You get one install command with a one-time token.
2. **Run it on the VPS.** The installer sets up a light desktop with a virtual screen, because your server has none, and starts the Tabdoor agent as a service that comes back after every reboot.
3. **Click Connect.** The desktop opens in your browser tab.

That's it. The agent only connects *out*, so you don't add a firewall rule or touch your provider's security group. Nothing on the server listens for the internet.

## What you get

- **A real desktop**, sized to your browser window. Resize the window and the screen follows.
- **Clipboard both ways**, and files: drag them into the tab to upload, or download from the server.
- **The same desktop from anywhere.** Your laptop, your work computer, a tablet. Nothing to install on any of them.
- **A link of its own.** Every desktop has a connect link you can bookmark. The key in it never reaches our servers, so treat it like a password.
- **End-to-end encryption.** We introduce your browser to your server; we can't see the picture.

## Good to know

- **Pick a server near you** if you'll use it for hours. The pointer is always instant, because it's drawn in your browser; everything else takes a trip to the server and back.
- **Small servers are fine.** The desktop is light, and the agent is a single file of about 20 MB.
- **Sound and company.** You can turn on the server's sound, and up to five browsers can watch one desktop at once.

## Try it

It's free during the beta, for up to 2 desktops. [Create an account](/signup), add your VPS, and you'll be looking at its desktop in about a minute.
