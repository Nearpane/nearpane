---
title: Getting started
description: What Tabdoor is, what your machine needs, and how to get its desktop into a browser tab.
---

## What Tabdoor is {#what}

Tabdoor gives you the desktop of your own server or computer in a browser tab. You install a small agent on that machine. It only connects *out*, so the machine needs no open ports, no VPN and no port forwarding.

The picture travels over WebRTC, directly between your browser and the machine whenever the network allows it. Keyboard, mouse, clipboard and files go the same way, all end-to-end encrypted.

## Add your first desktop {#first-desktop}

1. [Create an account](/signup) with your email and a password of at least 10 characters.
2. On the dashboard, click **Add desktop** and choose Linux or Windows. If it's a server without a desktop, turn on the switch that installs one.
3. Copy the command and run it on that machine. It downloads the agent, checks it and installs it. The token in it works once, for an hour.
4. The dialog tells you when the machine has joined. Click **Connect** on its card.

More about each system: [Linux](/help/install/#install-linux), [Windows](/help/install/#install-windows).

## What you need {#requirements}

| | Supported |
|---|---|
| Browser | A current Chrome, Edge, Firefox or Safari, on a computer, tablet or phone |
| Linux machine | x86_64, Debian 12+ or Ubuntu 24.04+, with an X11 desktop. No desktop? The installer can add one. Wayland isn't supported yet |
| Windows machine | x86_64, Windows 10 1703+ or Windows Server 2019+. The primary monitor is shared |
| macOS machine | Not offered in the dashboard yet |
| Network | Outbound access to {{host}} on port 443. For a direct connection, a public IP or IPv6 address on the machine helps most |
