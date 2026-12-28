---
title: Security and access
description: How connections are protected, who can get in, and what to do when a link leaks.
---

## How connections are protected {#how-secure}

- Video, keyboard, mouse, clipboard and files are encrypted end to end between your browser and the machine.
- Browser and agent prove to *each other* that they hold the key before anything starts. Someone who controls the network in between can't pose as either side.
- The machine listens on no port. The agent only connects out.
- After 5 failed attempts in 10 minutes, the agent refuses new ones for 5 minutes.

## Who can connect {#access}

This is chosen on the machine itself, so nobody can change it from the dashboard:

| Command | Who can connect |
|---|---|
| `tabdoor-agent access account` | Members of the desktop's workspace, people with a share link, and anyone with the connect link. The default |
| `tabdoor-agent access link-only` | Only people with the connect link. The dashboard shows its status, but neither it nor our service can let anyone in |

[Restart the agent](/help/install/#restart) after changing it.

## A connect link leaked {#leaked-link}

Run this on the machine, then [restart the agent](/help/install/#restart). It prints the new link, and every old one stops working:

```
tabdoor-agent reset-key
```

Access from the dashboard isn't affected. If it was a *share link*, just revoke it under **Sharing** on the desktop's page.

## Your account {#account}

Your account page lists the browsers that are signed in. If you don't recognise one, sign it out and change your password; that signs out all the others too. Forgot the password? Use the link on the [log in page](/forgot-password).
