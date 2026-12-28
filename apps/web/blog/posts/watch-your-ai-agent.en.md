---
title: Give your AI agent a screen you can watch
description: Computer-use agents work best on a real desktop. Here's how to run one on a server, watch it live from any browser, and take over the moment it needs a human.
date: 2026-12-10
category: story
cover: agent
---

AI agents that use a computer the way people do, by looking at the screen and clicking, are getting good. Good enough that the interesting question isn't *can it do the task*, but *where should it run, and how do I keep an eye on it?*

Your laptop is the wrong answer. You can't use it while the agent does, the agent can see everything you have open, and closing the lid ends the run. A server is a much better home: it's always on, it can be wiped and rebuilt, and it holds only what you put there.

> The catch is that a server has no screen. And an agent you can't see is an agent you can't trust.

## What you actually want

Talk to anyone who runs these agents and the wish list is short:

- **Watch it live.** Not a log of screenshots after the fact: the real screen, as it happens.
- **Take over in a second.** When the agent hits a login page, a two-step verification prompt, or a "Delete everything?" button it shouldn't press alone, you want to grab the mouse, do the human part, and hand it back.
- **From anywhere.** On your work laptop, at home, on a borrowed computer. Without installing anything.
- **Without opening the server up.** An agent machine often holds API keys and logged-in sessions. The last thing it needs is an open VNC port.

That's exactly the shape of Tabdoor.

## The setup

1. **Pick a server.** Any Linux VPS or cloud VM works. It doesn't need a monitor: the Tabdoor installer sets up a light virtual desktop, and the screen resizes to your browser window.
2. **Install Tabdoor.** One command on the server. The agent only connects out, so you don't touch the firewall.
3. **Start your AI agent** on that desktop, exactly as you would on any Linux machine.
4. **Open the desktop in your browser.** From the dashboard, or with the desktop's own connect link.

Now you have a window into the agent's world. Leave it in a tab and glance at it, or sit and watch the whole run.

## Taking over, and handing back

When the agent gets stuck or needs a decision, just start using the mouse and keyboard. It's the same desktop, so whatever you do, the agent sees on its next look at the screen. Type the password it shouldn't know, tick the box, close the dialog, then let go and let it carry on.

No special "pause" mode, no screen-sharing session to start. You're simply both at the same computer.

## Why it matters that we can't see it

An agent's screen is full of things you wouldn't want on someone else's server: your inbox, your dashboards, the sites it's logged in to. With Tabdoor the picture is end-to-end encrypted between the server and your browser. The key is in your link and is never sent to us. We help the two ends find each other, and that's all we can do.

## Sharing with your team

Put the agent's machine in a team workspace and teammates can open it from their own dashboard: handy when the person who knows the tricky step isn't you. Up to five browsers can watch at once and one is in control, so it works like passing the keyboard: when one person pauses, the next can take over with a click.

## Good things to know

- **Use a server near you** for the snappiest feel. The pointer is always instant, because it's drawn in your browser; everything else takes a round trip to the server.
- **Keep the agent's machine for the agent.** A fresh VM with only the accounts it needs is easier to reason about, and easy to rebuild.
- **If the network blocks direct connections**, Tabdoor tells you what to change. The paid plans include a relay for those networks.

## Try it

Tabdoor is free during the beta: up to 2 desktops and a team of up to 3. [Create an account](/signup), add your agent's server, and you'll be watching it in about a minute.
