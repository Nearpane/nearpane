---
title: Installing the agent
description: Linux, Windows and private networks, plus updating, checking and removing the agent.
---

## Linux {#install-linux}

Run the command from **Add desktop** in a terminal on that machine. It downloads a single file that carries everything it needs, then installs it:

```
sudo ./tabdoor-agent install --signal {{signal}} --token <token>
```

- `--desktop` also installs a headless desktop (Xorg and XFCE), for servers that have no screen. Leave it out to share the X11 session that is already running.
- The agent runs as a service for the user who ran `sudo`, and starts with the machine. Use `--user name` for someone else.
- Already installed? Run it again with a new token. The machine keeps its device id and joins your workspace.

## Windows {#install-windows}

Open PowerShell **as Administrator** and run the command from **Add desktop**.

- It installs a service that starts with Windows.
- The sign-in and lock screens, UAC prompts and switching users all work remotely. Each of these reconnects the browser, which takes a second or two.
- Logs are in `%ProgramData%\tabdoor\agent.log`.

## A service on a private network {#private-network}

If your organisation runs Tabdoor with its own certificate authority, every machine and browser must trust it.

- **Machines:** the command from **Add desktop** already includes the certificate.
- **Browsers:** add the certificate your administrator gives you to the system's trusted roots, then restart the browser.

## Updates {#updates}

The agent updates itself. It downloads a new version, checks its signature, and switches once nobody is connected, so an update never interrupts you. To decide yourself, turn off **Install updates automatically** in the desktop's settings; the same place then has a button to update.

## Check an install {#check}

This says in its first line whether the agent is online, and if not, why. Below that: who is connected, the account, and the commands to restart it, read its logs and uninstall it. On Linux:

```
tabdoor-agent status
```

On Windows, in PowerShell:

```
& "$env:ProgramFiles\tabdoor\tabdoor-agent.exe" status
```

- On Linux, run it as the user the agent was installed for, or with `sudo`.
- If the agent isn't running, look at the logs it names, then run `tabdoor-agent check`. That loads every video component and names anything missing.
- If the command is unknown, the agent is an older one. Run the install command again; the desktop stays the same.
- Is the command there called `rdesk-agent`? That is its name from before the service became Tabdoor. It works the same, and keeps updating. To switch to the new names, run the install command again; the desktop, its links and its settings stay.

## Restart the agent {#restart}

From the dashboard: open the desktop's page, then **Actions**, **Restart the agent**.

On Linux (replace `alice` with the user it was installed for):

```
sudo systemctl restart tabdoor-agent@alice
```

On Windows, in an Administrator PowerShell:

```
Restart-Service tabdoor-agent
```

## Uninstall {#uninstall}

On Linux:

```
sudo tabdoor-agent uninstall
```

On Windows, in an Administrator PowerShell:

```
& "$env:ProgramFiles\tabdoor\tabdoor-agent.exe" uninstall
```

- This removes the service, the program, the tray icon and downloaded updates.
- The device id and key are kept, so installing again brings back the same desktop with the same links. Add `--purge` to delete them too; the old links then never work again.
- The desktop stays in your dashboard, offline, until you remove it there.
- On Linux, the desktop packages that `--desktop` installed stay.

## Agent commands {#commands}

On Linux, run these as the user the agent was installed for, and `install` and `uninstall` with `sudo`. On Windows, use an Administrator PowerShell. There, use the program's full path: `& "$env:ProgramFiles\tabdoor\tabdoor-agent.exe"`.

| Command | What it does |
|---|---|
| `tabdoor-agent install` | Install the service, create the device id and key, print the connect link |
| `tabdoor-agent status` | Show whether the agent is online, why not, and who is connected. `--json` for scripts |
| `tabdoor-agent uninstall` | Remove the agent. The device id and key are kept; `--purge` deletes them too |
| `tabdoor-agent link` | Print the connect link |
| `tabdoor-agent reset-key` | Make a new key; old links stop working (restart afterwards) |
| `tabdoor-agent enroll <token>` | Add this desktop to an account (restart afterwards) |
| `tabdoor-agent access account` or `link-only` | Choose [who can connect](/help/security/#access) (restart afterwards) |
| `tabdoor-agent trust-ca <file>` | Trust a private service's certificate (restart afterwards) |
| `tabdoor-agent check` | Check that every video component loads |
