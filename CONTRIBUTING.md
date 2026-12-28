# Contributing to Tabdoor

Thanks for helping. Bug reports, fixes, translations and docs are all welcome.

## Before you start

- **Security problems:** don't open an issue. See [SECURITY.md](SECURITY.md).
- **Bigger changes** (a new feature, a protocol change, a new dependency):
  open an issue first, so we can agree on the approach before you spend time
  on it.
- **Small fixes:** send a pull request directly.

## The CLA

Before your first pull request can be merged, you sign the
[Contributor License Agreement](CLA.md). A bot asks you on the pull request;
you reply with one sentence, once.

Why: Tabdoor is published under the AGPLv3, and the CLA also lets the project
offer the code under other terms (for example a commercial licence for
companies that can't use the AGPL). You keep the copyright in your work.

## Building and testing

The [README](README.md#develop-locally) covers the setup. In short:

```bash
pnpm install
TEST_DATABASE_URL=postgresql:///rdesk_test pnpm --filter @rdesk/server test   # wipes that database
pnpm --filter @rdesk/web test                                                  # type check
(cd agent && cargo test)
```

Run the tests for the parts you changed before you open the pull request.

## Pull requests

- One change per pull request, with a title that says what it does
  ("Viewer: pick the relay in the connection menu").
- Say in the description why, and how you checked it. For UI changes, add a
  screenshot.
- Keep personal configuration out: no real IP addresses, host names, keys or
  device ids. Use placeholders such as `rdesk.example.com`. CI scans every
  commit for secrets.
- New user-facing text goes into all three languages (English, Chinese,
  Russian) in `apps/web/src/lib/locales/`. If you can't translate, leave the
  English text in the other files and say so; someone will translate it.

## Licence

By contributing you agree that your work is published under the
[AGPLv3](LICENSE) and covered by the [CLA](CLA.md).
