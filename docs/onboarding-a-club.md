# Onboarding a New Club

Every club ("tenant") lives in its own directory under `tenants/<slug>/`. Adding a
club means adding one such directory and pointing a build at it. Nothing in the
shared code changes. Optional features (Club Assistant, a bylaws PDF, the FAQ /
Workouts Sheet tabs) are opt-in per club, so a club that doesn't configure them
renders the normal site with those pieces simply absent.

There is a ready-made scaffold at **`tenants/_template/`**. Directories whose slug
starts with `_` are skipped by the data pipeline (see `load_tenants()` in
`src/usms_scraper/tenants.py`), so the template never gets scraped or deployed.

## 1. Copy the template

```bash
cp -r tenants/_template tenants/<slug>        # e.g. tenants/cbm
```

Use a short lowercase slug (the club's abbreviation is a good choice). The slug is
the directory name and must match the `slug` field in `tenant.json`.

## 2. Fill in `tenant.json`

Required fields:

| Field | What it is |
|-------|------------|
| `slug` | Must equal the directory name (e.g. `cbm`). |
| `teamCode` | The club's USMS team code (used to fetch records, e.g. `COLM`). |
| `lmscId` / `lmscName` | The LMSC number and name (e.g. `55` / `South Carolina`). |
| `name` / `shortName` | Full club name and a short label used in the nav/footer. |
| `domain` | The site's public URL (used for canonical links, sitemap, JSON-LD). |
| `description` | One-sentence club description (SEO / page meta). |
| `hero.sub` / `hero.tagline` | The two lines under the club name in the hero. |
| `pool` / `address` | Home facility name and street/city/region/postalCode. |
| `scheduleNote` | Optional note under the practice schedule (can be empty). |
| `socials[]` | Footer "Connect" links (`label` + `url`; add `"sameAs": true` for official profiles, which feeds JSON-LD). |
| `sheet.publishedId` + `sheet.gids` | The club's Google Sheet (see step 4). `gids` needs `events`, `schedule`, `board`, `content`. |
| `records.startYear` | Earliest year to scrape records from. |

Optional blocks (leave them out entirely if not used):

- `colors` — `:root` CSS variable overrides (e.g. `{ "navy": "#102a43" }`).
- `documents[]` — footer "Resources" links such as a bylaws PDF (`{ "label", "url" }`).
- `clubAssistantId` (+ optional `clubAssistantUrls`) — turns on Club Assistant registration / member-login links. See
  [README → "Enabling Club Assistant"](../README.md#enabling-club-assistant).
- `sheet.gids.faq` / `sheet.gids.workouts` — optional Sheet tabs. See
  [README → "Adding the FAQ Tab" / "Adding the Workouts Tab"](../README.md#adding-the-faq-tab).
- `images.accountHash` — Cloudflare Images account hash, if using it for photos.

## 3. Add content and assets

Under `tenants/<slug>/`:

- `content/about.md` — the About section (Markdown). **Required.**
- `content/coaches/*.md` — one file per coach (frontmatter `name`, `photo`; body is the bio). Optional.
- `content/classes/*.md` — programs/classes cards (frontmatter `title`, optional `links`, `callout`, `flyer`). Optional.
- `content/fallback/{schedule,events,board,faq}.json` — static/SEO content shown before (or instead of) the live Google Sheet. Optional but recommended.
- `public/` — the club's static assets: `favicon-32.png`, `favicon.ico`, `apple-touch-icon.png`, `icon-512.png`, coach photos, flyers, etc. The template ships an empty `public/`; drop real assets in.

The static fallback content renders at build time (so the site works with no JS and
for search engines); the Google Sheet overrides it at runtime when reachable.

## 4. Set up the Google Sheet

1. Create a Google Sheet with tabs **Events**, **Schedule**, **Board**, **Content**
   (and optionally **FAQ**, **Workouts**).
2. File → Share → **Publish to web**.
3. Put the published ID in `sheet.publishedId` and each tab's `gid` in `sheet.gids`.

Column formats for each tab are documented in the main
[README](../README.md#managing-website-content).

## 5. Pull in records (data pipeline)

```bash
hatch run refresh -- --tenant <slug> --full     # scrape all years from records.startYear
hatch run publish -- --tenant <slug>            # transform + copy records into public/data
```

This needs a correct `teamCode`, `lmscId`, and `records.startYear`. Records write to
`tenants/<slug>/public/data/`. (As of this writing USMS results require login, so the
scraper may be paused — see the USMS correspondence in the repo history.)

## 6. Preview and deploy

```bash
cd web && TENANT=<slug> npm run dev      # live preview of the new club
TENANT=<slug> npm run build              # production build into web/dist
```

Each club is its own **Cloudflare Pages** project on this repo: root directory
`web`, build command `npm run build`, and environment variable `TENANT=<slug>`.

## 7. Verify a non-integration club renders cleanly

A club without the optional blocks must build with no leftover template markers and
no broken references:

```bash
cd web && TENANT=<slug> npm run build
grep -c 'tenant:' dist/index.html        # expect 0 (all section markers resolved)
```

The `tenants/_template/` scaffold is intentionally a club with **no** `clubAssistantId`, so building it (`TENANT=_template npm run build`) is a quick regression check
that non-integration sites still render correctly.
