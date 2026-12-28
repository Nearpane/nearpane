---
title: Connecting
description: From the dashboard, with a link, or together with other people, and how the connection finds its way.
---

## From the dashboard {#dashboard}

Click **Connect** on a desktop's card. The card shows how it is doing:

| Status | Meaning |
|---|---|
| Online | The agent is connected and nobody is viewing |
| In use | Someone is connected right now. You can join them |
| Offline | The machine is off, asleep or without a network, or the agent stopped |

## Share links {#share}

To let someone in without an account, open the desktop's page, then **Sharing**. Give the link a name and choose how long it works: 1 hour, 8 hours, 1 day or 7 days.

- Whoever opens it can see **and control** the desktop, so send it as you would a password.
- The link is shown once. Copy it right away.
- Revoke it any time; a session that uses it ends at once.

## The connect link {#link}

Every desktop also has a permanent link of its own. It works without an account and never expires, so keep it to yourself. Print it on the machine:

```
tabdoor-agent link
```

The key after `#` is never sent to our servers, and the page removes it from the address bar after reading it. If it leaks, see [A connect link leaked](/help/security/#leaked-link).

## Several people at once {#several-viewers}

Up to five browsers can watch one desktop. One of them is in control at a time:

- Whoever is typing or clicking keeps control. Once they pause for about two seconds, the next click or key from someone else takes over.
- Moving the mouse never takes control. Everyone sees the others' pointers, each in its own colour.
- The people button in the toolbar shows who is watching. There you can take control or let others take it.
- The clipboard and file transfers go to whoever is in control.

## Direct or through the relay {#route}

Tabdoor first tries to connect your browser and the machine directly, which is fastest. If the network blocks that, a relay can carry the connection. It stays end-to-end encrypted, so the relay can't see your screen.

{{#hosted}}The relay is part of the Pro and Team plans; see [pricing](/pricing/). A workspace's admins turn it on or off on its plan card. {{/hosted}}{{#selfhosted}}Whether there is a relay depends on how your administrator set up this service. {{/selfhosted}}While connected, open the connection menu (the coloured dot in the toolbar, **More** on a phone) to choose the route yourself. If there are several relay regions, you can pick one there or on your account page.
