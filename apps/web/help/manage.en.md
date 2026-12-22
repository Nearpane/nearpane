---
title: Desktops and teams
description: Settings for each desktop, remote actions, and sharing machines with a team.
---

## Desktop settings {#desktop-settings}

Click the settings button on a desktop's card. Leave a field empty to use the agent's default. Video settings apply from the next connection, the switches right away.

| Setting | Default | |
|---|---|---|
| Frame rate | 30 | Over the internet |
| Bitrate cap | 4000 kbps | An upper limit. The picture adapts to the network below it |
| On a LAN: frame rate | 60 | Used on a fast local network |
| On a LAN: bitrate cap | 20000 kbps | |
| Clipboard sync, file transfer | On | Turn off what people who connect shouldn't be able to do |

Here you can also rename a desktop, tag it, move it to another workspace you manage, or remove it from the account. The connect link of a removed desktop keeps working.

## Remote actions {#actions}

Open a desktop's page, then **Actions**, to do things without connecting:

- **Send a message** to whoever is at the desktop.
- **Lock the screen.**
- **Restart the agent.** Sessions end; it's back within seconds.
- **Restart the computer.** Unsaved work there is lost.

What isn't available on a machine is greyed out.

## Workspaces and roles {#workspaces}

Everyone has a personal workspace. Create a team from the switcher at the top of the dashboard, then move desktops into it from their settings.

| Role | Can |
|---|---|
| Owner | Do everything, including deleting the team and changing owners |
| Admin | Manage members, except owners; add, configure, move and remove desktops |
| Member | See the team's desktops and connect to them |

Deleting a team takes its desktops out of the account; their connect links keep working.

## Inviting people {#invites}

Open **Members**, enter an email address and choose a role. You get an invite link to send them yourself. It works once, for 7 days, and only for an account with that email address. They can create the account when they open the link.

## Activity {#activity}

**Activity** lists who added, moved or changed a desktop, created or revoked a share link, and joined or left. A desktop's own page also has its past sessions.
{{#hosted}}
## Your plan {#plan}

A plan belongs to one workspace, personal or team, and sets how many desktops, people and share links it can have. The plan card shows how much you are using. The owner can change the plan there. [Compare the plans](/pricing/).
{{/hosted}}
