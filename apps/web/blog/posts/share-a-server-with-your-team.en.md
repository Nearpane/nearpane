---
title: Share a server with your team, not its passwords
description: Team workspaces, roles and time-limited share links: how to give teammates and contractors a server's desktop without handing out SSH keys or VPN accounts.
date: 2026-12-10
category: story
cover: team
---

Sooner or later someone else needs the machine. A teammate has to check the GPU box, a contractor needs ten minutes on the staging server, a colleague in another city wants to see what your AI agent is doing.

The old way is to hand out access: an SSH key, a VPN account, a VNC password that ends up in a chat message and stays valid for years. Each one is easy to give and easy to forget to take back.

Tabdoor lets you share the **desktop** instead, with access that matches the job.

## A workspace for the team

Everyone starts with a personal workspace. Create a team from the switcher at the top of the dashboard, move your machines into it, and invite people by email. Each person gets a role:

- **Member:** sees the team's desktops and connects to them.
- **Admin:** also adds, configures, moves and removes desktops, and manages members.
- **Owner:** everything, including the team itself.

Invites are links that work once, for 7 days, and only for the account with that email address. Remove someone from the team and its desktops disappear from their dashboard. No keys to rotate, unless they also kept a connect link (more on that below).

## Share links for everyone else

Not everyone needs an account. For a contractor or a one-off look, create a **share link** for a single desktop:

- Give it a name, so you know who it's for.
- Choose how long it lasts: 1 hour, 8 hours, 1 day or 7 days.
- Revoke it any time, and any session using it ends right away.

The person opens the link in their browser and is on the desktop. There's nothing for them to install and nothing to sign up for. Keep in mind that whoever opens it can use the desktop, so send it the way you'd send a password.

## See what happened

Every team has an **activity log**: who added or removed a desktop, changed its settings, created or revoked a share link, invited someone or changed a role. When you wonder how something changed, the answer is a click away.

## Taking turns

Up to five browsers can watch a desktop at once, and one of them is in control. Everyone sees the others' pointers, each in its own colour. Whoever is using the desktop keeps control; once they pause for two seconds, the next click or key from someone else takes it. In practice it works like passing the keyboard, and it means two people never fight over one mouse.

## Lock it down further

For a machine that should only ever be reached by link, the owner of the server can switch it to **link-only** access on the machine itself. Then neither the dashboard nor our service can let anyone in; only people holding its connect link can. And if a link ever leaks, one command on the server makes every old link stop working.

## Try it

The free plan covers up to 2 desktops, teams of up to 3 people and 3 active share links per desktop, free during the beta. [Create an account](/signup), make a team, and invite the first person.
