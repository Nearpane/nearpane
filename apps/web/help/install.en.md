---
title: Installing the agent
description: Linux, Windows and private networks, plus updating, checking and removing the agent.
---

## Linux {#install-linux}

Run the command from **Add desktop** in a terminal on that machine. It downloads a single file that carries everything it needs, then installs it:

```
sudo ./rdesk-agent install --signal {{signal}} --token <token>
```

- `--desktop` also installs a headless desktop (Xorg and XFCE), for servers that have no screen. Leave it out to share the X11 session that is already running.
- The agent runs as a service for the user who ran `sudo`, and starts with the machine. Use `--user name` for someone else.
- Already installed? Run it again with a new token. The machine keeps its device id and joins your workspace.

## Windows {#install-windows}

Open PowerShell **as Administrator** and run the command from **Add desktop**.

- It installs a service that starts with Windows.
- The sign-in and lock screens, UAC prompts and switching users all work remotely. Each of these reconnects the browser, which takes a second or two.
- Logs are in `%ProgramData%\rdesk\agent.log`.

## A service on a private network {#private-network}

If your organisation runs rdesk with its own certificate authority, every machine and browser must trust it.

- **Machines:** the command from **Add desktop** already includes the certificate.
- **Browsers:** add the certificate your administrator gives you to the system's trusted roots, then restart the browser.

## Updates {#updates}

The agent updates itself. It downloads a new version, checks its signature, and switches once nobody is connected, so an update never interrupts you. To decide yourself, turn off **Install updates automatically** in the desktop's settings; the same place then has a button to update.

## Check an install {#check}

Use this first when a machine never comes online. It loads every video component and names anything missing:

```
rdesk-agent check
```

On Linux, this shows whether the service is running and why it stopped:

```
systemctl status 'rdesk-agent@*'
journalctl -u 'rdesk-agent@*'
```

## Restart the agent {#restart}

From the dashboard: open the desktop's page, then **Actions**, **Restart the agent**.

On Linux (replace `alice` with the user it was installed for):

```
sudo systemctl restart rdesk-agent@alice
```

On Windows, in an Administrator PowerShell:

```
Restart-Service rdesk-agent
```

## Agent commands {#commands}

On Linux, run these as the user the agent was installed for, and `install` and `uninstall` with `sudo`. On Windows, use an Administrator PowerShell.

| Command | What it does |
|---|---|
| `rdesk-agent install` | Install the service, create the device id and key, print the connect link |
| `rdesk-agent uninstall` | Remove the service. The device id and key are kept, so a reinstall has the same links |
| `rdesk-agent link` | Print the connect link |
| `rdesk-agent reset-key` | Make a new key; old links stop working (restart afterwards) |
| `rdesk-agent enroll <token>` | Add this desktop to an account (restart afterwards) |
| `rdesk-agent access account` or `link-only` | Choose [who can connect](/help/security/#access) (restart afterwards) |
| `rdesk-agent trust-ca <file>` | Trust a private service's certificate (restart afterwards) |
| `rdesk-agent check` | Check that every video component loads |
