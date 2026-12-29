# Search engines

What the site gives search engines, and the one-time steps to get it into
Google and Bing once it runs at its final address. Nothing here is needed for
Tabdoor to work.

## What the site already does

- **Static blog pages.** `apps/web/blog` builds every post as plain HTML with
  a description, Open Graph tags and links between its language versions
  (hreflang). The pricing page (`/pricing/`) and the help center (`/help/`,
  texts in `apps/web/help`) are built the same way. Crawlers don't need to run JavaScript to read them.
- **The landing page** (`/`, `/zh/`, `/ru/`) is turned into HTML at build time
  on a hosted build with `RDESK_SITE_URL` set (`apps/web/prerender.ts`); the
  app then takes over in the browser.
- **Unknown addresses** get a 404 status, and the app's own pages (`/login`,
  `/c/…`) are marked `noindex`. A new route in `apps/web/src/main.tsx` also
  goes in `apps/web/docker/nginx.conf`.
- **Link previews** use the pictures in `apps/web/public/og`, drawn by
  `node apps/web/blog/og.ts`.
- **Structured data** (schema.org) on the landing page and blog posts. When you
  change a post, set `updated: YYYY-MM-DD` in its front matter: it's the
  `lastmod` in the sitemap.
- **With `RDESK_SITE_URL` set at build time**, the build adds `sitemap.xml`,
  `robots.txt` (which points to the sitemap and keeps crawlers out of `/api/`,
  `/c/`, `/s/` and `/invite/`) and canonical links.

## Repository variables

Set these under *Settings › Secrets and variables › Actions › Variables*. The
publish workflow passes them to the web image, and the deploy job uses the
last one. None of them is secret: every one ends up in public pages.

| Variable | Value | Used for |
|---|---|---|
| `RDESK_SITE_URL` | `https://rdesk.example.com` (no trailing slash) | sitemap, robots.txt, canonical links, landing page HTML |
| `RDESK_GOOGLE_SITE_VERIFICATION` | the `content` value of Search Console's HTML tag | verifying the site in Google |
| `RDESK_BING_SITE_VERIFICATION` | the `content` value of Bing's `msvalidate.01` tag | verifying the site in Bing |
| `RDESK_INDEXNOW_KEY` | any 8 to 128 letters, digits or dashes, e.g. `openssl rand -hex 16` | IndexNow, below |

A variable takes effect with the next image built from `main`.

## Google

Google has no submission API for ordinary pages, so this goes through Search
Console, signed in as whoever should own the site's search data.

1. Open [Search Console](https://search.google.com/search-console) and add a property:
   - **Domain** property: verify it with the DNS TXT record Google shows. This
     covers every subdomain and needs no build.
   - **URL prefix** property: choose *HTML tag* and put the `content` value in
     `RDESK_GOOGLE_SITE_VERIFICATION`. Then let a build deploy and click
     *Verify*.
2. Under *Sitemaps*, submit `sitemap.xml`.
3. Optional: use *URL inspection › Request indexing* for the landing page and
   the newest posts.

First pages usually appear within a few days. A new site can take a few weeks
to rank.

## Bing

1. Open [Bing Webmaster Tools](https://www.bing.com/webmasters). The quickest
   way is *Import from Google Search Console*, which brings the site and its
   sitemap. Otherwise, add the site and verify it:
   - with a DNS CNAME record, or
   - with the `msvalidate.01` meta tag: put its `content` value in
     `RDESK_BING_SITE_VERIFICATION`.
2. Submit `sitemap.xml` under *Sitemaps*.
3. **IndexNow**, for Bing, Yandex, Seznam and Naver; it needs no account:
   1. Set `RDESK_INDEXNOW_KEY` along with `RDESK_SITE_URL`. The site then
      serves `/<key>.txt`.
   2. After every deploy, the deploy job runs `deploy/indexnow.mjs`, which
      sends every page in the sitemap.

   To ping by hand:

   ```sh
   RDESK_SITE_URL=https://rdesk.example.com RDESK_INDEXNOW_KEY=<key> node deploy/indexnow.mjs
   ```

## Checking

```sh
curl -s https://rdesk.example.com/robots.txt
curl -s https://rdesk.example.com/sitemap.xml | head
curl -s https://rdesk.example.com/blog/ | grep -E 'canonical|description|site-verification|msvalidate'
```
