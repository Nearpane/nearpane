# Security

Tabdoor gives remote control of computers, so we treat security reports as our
top priority.

## Reporting a vulnerability

Please report it privately, through GitHub:
**Security → Report a vulnerability** on this repository
(private vulnerability reporting). Don't open a public issue or pull request.

Include what you can of:

- what is affected (the agent, the API, the web app, the relay) and which
  version or commit,
- how to reproduce it,
- what an attacker could do with it.

## What to expect

- We confirm we received the report within **3 working days**.
- We tell you what we think of it, and our plan, within **10 working days**.
- We fix it, release the fix, and then publish an advisory. We credit you in
  the advisory unless you'd rather not be named.

Please give us reasonable time to fix the problem before you disclose it
publicly; we aim for 90 days at most.

## Scope

In scope: this repository's code (agent, server, web app, Android app,
packaging and install scripts) and the hosted service built from it.

Out of scope: denial of service by volume, findings that need a device that
is already compromised, missing hardening headers without an impact, and
social engineering. Please don't test against other people's accounts or
desktops, or run automated scans against the hosted service; set up your own
instance instead (see the README).

## Supported versions

Fixes go into `main` and the next release. The agents update themselves; we
don't backport fixes to older versions.
