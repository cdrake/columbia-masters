# Masters Swim Club Sites

A multi-tenant website platform + data pipeline for US Masters Swimming clubs (first tenant: Columbia Masters, COLM). Each club gets a static site — records, schedule, events, coaches, gallery — built from one shared codebase and deployed on Cloudflare Pages.

## Architecture

```
Records CSVs (data/csv) → Transformer → JSON ───────────────┐
Google Sheet (per club: schedule/events/board/content) ─────┼→ Static site (Vite)
tenants/<slug>/ (identity, bios, classes, fallbacks, assets) ┘
```

- **Tenants** live under `tenants/<slug>/` — `tenant.json` (identity, domain, Sheet ids), markdown content (about, coach bios, classes), JSON fallbacks, and the club's static assets in `public/`
- **Records** come from CSVs committed under `data/csv` (all courses, events, genders and age groups). Nothing here loads usms.org pages: the old scraper and its scheduled workflows have been removed, so the records stay as last imported until a new source, such as a USMS data feed, is added. See [DATA.md](DATA.md).
- **Web build** (`web/`, Vite) renders one club per build: `TENANT=<slug> npm run build` (defaults to `colm`). Each club is its own Cloudflare Pages project pointing at this repo with that env var.

## Quick Start

```bash
pip install hatch
hatch shell
```

## Adding a Club

Follow [ONBOARDING.md](ONBOARDING.md). `tenants/_template/` is a minimal club with every
optional feature off; `TENANT=_template npm run build` checks that a plain club still builds.

## Keeping Data Up to Date

Rebuild everything in one shot:

```bash
hatch run refresh                          # all clubs: records JSON (if missing), gallery/locations indexes, Sheet snapshot
hatch run refresh -- --tenant colm         # a single club
hatch run refresh -- --tenant colm --full  # rebuild that club's records JSON from its CSVs
hatch run refresh -- --skip-sheet          # don't snapshot the Google Sheet
```

`refresh` works only from files in this repo plus each club's Google Sheet. It snapshots the Sheet into `tenants/<slug>/content/fallback/` (`hatch run sync-content` does only that). The **Sheet content sync** GitHub workflow does the same once a day and commits only when the Sheet changed, so the static HTML that search engines and AI agents read stays current. It is the only scheduled workflow.

`refresh` is idempotent: files are only rewritten when their content changes. Then commit and push: every club's Pages project rebuilds from the same commit.

## Managing Website Content

The website pulls dynamic content from a published Google Sheet. Organizers can update the site without any code changes or rebuilds — just edit the spreadsheet and the site reflects changes on the next page load.

The Google Sheet has four tabs, plus two optional ones for FAQs and sample workouts:

| Tab | What it controls |
|-----|-----------------|
| **Events** | Upcoming meets and competitions |
| **Schedule** | Practice days, times, and pool type |
| **Board** | Board members and their roles |
| **Content** | Hero text, about section, alerts, and other copy |
| **FAQ** *(optional)* | Frequently asked questions, shown as an expandable list |
| **Workouts** *(optional)* | Sample practices shown on the `/workouts/` page |

### Enabling Club Assistant

[Club Assistant](https://www.clubassistant.com/) is the registration and membership
system many USMS clubs use. The integration is optional and off by default. When it is
on, the site links swimmers to the club's own Club Assistant pages to join, renew and
sign in. It is links only: no Club Assistant scripts, no API calls and no member data
pass through the site.

**Turn it on:** add the club's Club Assistant ID to `tenants/<slug>/tenant.json` and
rebuild (or push; Cloudflare Pages rebuilds):

```json
"clubAssistantId": "2735"
```

**Find the ID:** open the club's online registration page in Club Assistant and copy
the `c=` number from its URL. Check that the page shows your club's name. A `c=` from a
meet link belongs to the club hosting that meet, which may not be yours.

**Turn it off:** delete the `clubAssistantId` line (and `clubAssistantUrls`, if
present) and rebuild. The site then renders exactly as it does without the
integration.

**What renders where (only while the ID is set):**

| Where | What | Links to |
|-------|------|----------|
| Hero, under the tagline | A short invite to register or renew, noting it covers USMS membership | — |
| Hero buttons (first) | **Register with Club Assistant** | `https://www.clubassistant.com/club/online_registration.cfm?c=<id>` |
| Footer → Resources | **Register / Membership** | same registration page |
| Footer → Resources | **Member Login** | `https://www.clubassistant.com/clubs/?c=<id>` (sign-in with the club prefilled) |
| AI agents | Both links under "Links" in `/llms.txt`, and as `club.clubAssistant` `{registration, login}` in `/api/content` and `data/site.json` | same two pages |

**Custom URLs (rarely needed):** if a club's pages live elsewhere, override either
link. Overrides apply only while `clubAssistantId` is set, and must be https:

```json
"clubAssistantId": "2735",
"clubAssistantUrls": {
  "registration": "https://www.clubassistant.com/club/...",
  "login": "https://www.clubassistant.com/clubs/..."
}
```

The build rejects a non-numeric ID or a non-https override, so a typo fails the
deploy instead of publishing a broken link.

### Adding the FAQ Tab

The FAQ section reads from an optional Sheet tab. Until a club adds one, the site shows the static fallback in `tenants/<slug>/content/fallback/faq.json` instead. To wire up the live Sheet version:

1. In the club's Google Sheet, add a new tab named **FAQ** with a header row: `question`, `answer` (one question per row; `answer` supports basic markdown like links and bold text).
2. Re-publish the sheet to the web if it isn't already published in full (File → Share → Publish to web).
3. Open the FAQ tab and copy its `gid` from the browser URL (the number after `gid=`).
4. Add that value to the tenant's `tenant.json` under `sheet.gids.faq`, e.g.:
   ```json
   "gids": { "events": 0, "schedule": 169167840, "board": 1134517228, "content": 439056656, "faq": 123456789 }
   ```
5. Commit and push — once deployed, the FAQ section pulls live from the Sheet and updates on every page load, no rebuild needed. The static fallback keeps working as a backup if the Sheet is ever unreachable.

### Adding the Workouts Tab

The `/workouts/` sample-workouts page (`tenants/<slug>/public/workouts/index.html`) is a standalone static page — it isn't part of the Vite build, so it can't read `tenant.json` at build time. Instead it fetches an optional **Workouts** Sheet tab directly at runtime, with the same published spreadsheet used everywhere else. Until that tab is wired up, the page shows the static workouts baked into the HTML.

Sheet schema — one row per set line, flat columns: `workout`, `bestFor`, `section`, `distance`, `details`, `rest`.

- `workout` — the workout's title (e.g. `1. Aerobic Endurance`), repeated on every row belonging to it.
- `bestFor` — short phrase shown next to "Best for:" in the header, also repeated per row.
- `section` — one of `Warm-Up`, `Pre-Set`, `Main Set`, `Cool-Down` for a normal set row, or the special values `Note` (a callout shown after the Main Set table) or `Total` (the yardage breakdown shown at the end — the page extracts the trailing `= 2,800 yd` into the compact header total automatically).
- `distance`, `details`, `rest` — the three table columns for normal rows; leave `distance`/`rest` blank for `Note`/`Total` rows.

To wire it up:

1. Add a new tab named **Workouts** to the club's Google Sheet with that header row, then add your rows (workouts can be added, removed, or reordered freely — the page renders whatever's there, in row order).
2. Re-publish to the web if needed (File → Share → Publish to web).
3. Open the Workouts tab and copy its `gid` from the browser URL.
4. In `tenants/<slug>/public/workouts/index.html`, find the `SHEET_GID` constant near the bottom of the file and set it to that number (it starts as `null`, meaning "no tab yet, show the static fallback").
5. Commit and push. The static markup in `#workouts-container` stays in the file as a fallback if the Sheet is ever unreachable — no need to remove it.

### Team Store Button

A club whose suit vendor has a team store behind a login form (no direct link) can add an optional `teamStore` block to `tenant.json`:

```json
"teamStore": {
  "label": "Team Store",
  "action": "https://www.augustaswimsupply.com/verify_access.cfm",
  "url": "https://www.augustaswimsupply.com/teams.cfm",
  "fields": { "txtUsername": "COLUMBIA", "txtPassword": "MASTERS" }
}
```

- The footer's Resources list gets a `label` button: a POST form with `fields` as hidden inputs, opening the store in the same tab. Only use a shared team code that is already public (e.g. on the club flyer); it is visible in the page source.
- In the **Events** tab, set an event's `url` to `team-store` to show a "Shop the team store" button instead of a link.
- `llms.txt` and `/api/content` (`club.teamStore`) list the store page `url` (defaults to `action`) with the login, since agents can't submit forms. A `team-store` event's url becomes that page. It is not added to JSON-LD.

### Publishing an Alert (e.g., Pool Closure)

To display a site-wide alert banner (pool closed, schedule change, etc.):

1. Open the **Content** tab in the Google Sheet
2. Add or edit a row with `key` = `alert_message`
3. Set `value` to the message (e.g., "Pool is closed today for maintenance")
4. The red banner appears at the top of the site on the next page load

To remove the alert, clear the `value` cell for `alert_message`.

### Content Keys Reference

| Key | Where it appears |
|-----|-----------------|
| `hero_sub` | Subtitle under the team name |
| `hero_tagline` | Tagline below the subtitle |
| `about_text` | First paragraph of the About section |
| `about_text_2` | Second paragraph |
| `about_text_3` | Third paragraph |
| `schedule_note` | Note displayed below the schedule grid |
| `alert_message` | Site-wide alert banner (red bar at top) |

## For AI Agents and Integrations

Every club site describes itself for agents and scripts. Nothing here needs a key, and CORS is open:

| URL | What it is |
|-----|-----------|
| `/llms.txt` | The club's current schedule, upcoming events, notice, coaches, board, FAQ and links as markdown, read live from the Sheet, plus API docs |
| `/api/content` | The same information as JSON. `?section=schedule` (or club, alert, about, events, board, faq, coaches) returns one part; `?format=md` returns the markdown |
| `/api/records` | Query the club's top times (see `llms.txt` for the parameters) |
| `/openapi.json` | OpenAPI 3.1 description of both APIs (also linked from every page's `<head>` and `data/index.json`) |

`/api/content` and `/llms.txt` read the Sheet through Cloudflare's cache (at most one Sheet fetch per tab every 5 minutes) and fall back to the last daily snapshot if the Sheet can't be read; the `source` field says which (`sheet`, `partial` or `fallback`). Only these routes and `/api/*` run Pages Functions, so ordinary page views never count toward the free tier's 100k requests/day.

## Editing the Site (Page Editor)

Club web admins can rearrange the home page, add content blocks, and create new pages at **`/admin/`** without touching code. The Google Sheet still owns the schedule, events, board, FAQ and site copy. The editor controls the *layout*: which sections appear, in what order, and any extra pages.

- **Built-in sections** (Hero, About, Schedule, …): drag to reorder or hide them. Their content still comes from the Sheet.
- **Blocks**: Heading, Text (markdown), Image (uploads are resized in the browser), Buttons, Callout, Embed (YouTube, Google Maps/Forms/Calendar) and Divider.
- **Pages**: each new page lives at `/<address>/` and can appear in the site menu. It is listed in the sitemap and `llms.txt` automatically.
- Drafts autosave in the admin's browser. **Publish** commits `tenants/<slug>/content/pages/*.json` (and any new images under `public/uploads/`) to `main` as one commit (`[admin:<slug>] …`, with no author email, since the repo is public; Cloudflare Access logs show who signed in). Cloudflare Pages then rebuilds, and the change is live in about 2 minutes. To roll back, revert the commit.
- If two admins publish at the same time, the second one is told and can either load the latest version or publish over it.

**Local:** `cd web && TENANT=colm npm run dev`, then open http://localhost:5173/admin/. In dev, Publish writes the tenant files directly; nothing is committed.

### Choosing a design

Every club can choose a site template in the editor, much like picking a theme in Word. Click **Design** in the editor's top bar. Hover over a design to preview it on the page, pick an accent color (or a custom one), then click **Apply design** and **Publish**.

| Design | Look |
|--------|------|
| **Lane Line** (default) | Classic navy and gold, clean cards, centered headings |
| **Deep End** | Dark and athletic, huge condensed headlines, bright accent |
| **Morning Swim** | Bright and rounded, friendly type, a sunny lane-tile hero |
| **Kickboard** | Loud and playful, thick outlines, offset shadows, candy colors |
| **Heritage** | Traditional club, cream paper, forest green, serif headlines, gold rules |
| **Open Water** | Calm and airy, ocean-gradient hero with a wave edge, sky-blue sections |
| **Pace Clock** | Crisp Swiss grid, numbered sections, monospace times |
| **Poolside** | Seventies retro, sunset stripes, chunky script headlines |

- The choice is saved in `tenants/<slug>/content/site.json`, for example `{ "theme": "morning-swim", "accent": "#ffd166" }`. If the file is missing, the club gets Lane Line with its `tenant.json` colors. A bad value fails the build, so the last good deploy stays live.
- Designs change only CSS and fonts. The content, Sheet overrides and element ids are the same in every design.
- A chosen accent is applied to `<html>`, so it takes priority over `colors.accent` in `tenant.json`.
- **Preview without publishing:** add `?theme=<id>&accent=%23rrggbb` to any page URL, for example `/?theme=deep-end`. The **Preview full site** link in the Design gallery opens one. The design switches in the browser, and nothing is saved. On the dev server, a floating **Design** switcher in the corner changes it live.
- To add a design:
  1. Add an entry to `THEMES` in `web/shared/site.ts`.
  2. Create `web/src/themes/<id>.css`, with every rule scoped under `[data-theme="<id>"]`. The token block must use `:root[data-theme="<id>"], [data-theme="<id>"]`.
- The standalone `/workouts/` page is a static file outside the build, so it keeps the default look.

### One-time setup per club (Cloudflare dashboard)

> Launching a whole new club, including the tenant files, the Sheet and `<slug>.swimclubs.org`? Follow [ONBOARDING.md](ONBOARDING.md).

1. **Access application.** Go to Zero Trust → Access → Applications → *Self-hosted*. Add these hostnames/paths:
   - `<club-domain>/admin*`
   - `<club-domain>/api/admin/*`
   - the same two paths on `<project>.pages.dev` and `*.<project>.pages.dev` (previews)

   Add an *Allow* policy listing the admins' emails, and copy the application's **AUD tag**.
2. **GitHub token.** Create a fine-grained personal access token with access to this repository only and the **Contents: Read and write** permission.
3. **Pages environment variables.** In the Pages project → Settings → Variables and Secrets, for Production:
   | Name | Value |
   |------|-------|
   | `TENANT` | club slug (already set for the build) |
   | `GITHUB_TOKEN` | the token from step 2 (type: *Secret*) |
   | `GITHUB_REPO` | `owner/repo`, e.g. `cdrake/columbia-masters` |
   | `GITHUB_BRANCH` | optional, defaults to `main` |
   | `ACCESS_TEAM_DOMAIN` | your Zero Trust team name, e.g. `myteam` (from `myteam.cloudflareaccess.com`) |
   | `ACCESS_AUD` | the AUD tag from step 1 |
4. Redeploy. Until every variable is set, `/api/admin/*` returns "isn't set up yet". The API also re-checks the Access login on every request, so it stays closed even if step 1 is incomplete.
5. *(Optional, multi-club)* Set **Build watch paths** to `web/*` and `tenants/<slug>/*`, so an edit to one club doesn't rebuild every other club.

> Admin edits land on `main`. Run `git pull` before pushing local `hatch run refresh` commits.

## Photo Uploads (R2)

`/admin/photos/` lets signed-in admins upload meet and practice photos to the gallery. The browser resizes each photo to 2048px plus a 480px thumbnail and re-encodes it as JPEG, which drops EXIF and GPS data. The `POST /api/admin/photos` Function then stores the files in an R2 bucket under `<slug>/<event>/` and updates `<slug>/index.json`. The site reads that index and the images straight from the bucket's public domain, so viewing the gallery never runs a Function. Uploaded events are merged into the static `gallery/index.json` events.

It stays inside Cloudflare's free tier:
- **Storage.** R2 gives 10 GB per account. Uploads stop at `PHOTOS_QUOTA_BYTES`, which defaults to 8 GB. The quota is counted across **every club sharing the bucket**, not per club, and the upload page shows how much is used.
- **Writes.** Each upload costs about 4–6 Class A operations against a free 1M per month.
- **Reads.** Gallery views come from the bucket's custom domain, which is cached and has free egress.

Dev: `npm run dev` stores uploads in `web/.dev-photos/` (gitignored) and serves them at `/dev-photos/`. No setup is needed.

### One-time setup (Cloudflare dashboard)

1. **Create the bucket.** Go to R2 → Create bucket, for example `club-photos`. Use one bucket for all clubs. Enabling R2 may ask for a payment method even on the free plan; usage under the limits above isn't billed.
2. **Bind it.** In the Pages project → Settings → Bindings, add an R2 bucket binding named **`PHOTOS`** to that bucket, for **Production only**. A Preview binding to the same bucket would put test uploads into the live gallery, so either leave Preview unbound (uploads then return a clean "not set up" error) or bind it to a separate test bucket. Optionally set the `PHOTOS_QUOTA_BYTES` variable, for example `8000000000`.
3. **Public domain.** In the bucket → Settings → Custom Domains, add one such as `photos.columbiamastersswim.org`. Don't use the `r2.dev` URL: it is rate-limited and not cached.
4. **CORS.** In the bucket → Settings → CORS policy, allow `GET` from the club site origin(s):
   ```json
   [{ "AllowedOrigins": ["https://columbiamastersswim.org"], "AllowedMethods": ["GET"], "AllowedHeaders": ["*"], "MaxAgeSeconds": 86400 }]
   ```
   The `<img>` tags work without this policy, but fetching `index.json` from the site doesn't.
5. **Tenant config.** Add this to `tenants/<slug>/tenant.json`:
   ```json
   "photos": { "baseUrl": "https://photos.columbiamastersswim.org/" }
   ```
   Then redeploy. Without `photos.baseUrl` the site shows only the static gallery.
6. **Access.** `/admin/photos/` and `/api/admin/photos` are already covered by the editor's Access application (`/admin*`, `/api/admin/*`). Everyone on its Allow policy can upload. Each person who signs in takes an Access seat (the free plan has 50, shared across clubs).

### Gallery Video

The same page takes short MP4 clips (up to 10 MB each) alongside photos. The browser grabs a frame about 1 second in as the poster, and the Function stores `<id>.mp4` plus `<id>-poster.jpg` in the same bucket and index. The gallery shows them with `<video preload="none">`, so nothing downloads until someone presses play. Each event shows its first 6 videos (upload order) with a "Show all" button for the rest; change the count with `"videosShown"` in tenant.json `photos`. R2 serves byte ranges, so seeking works without a streaming service.

Videos are not re-encoded on upload; prepare them first. This turns camera footage (GoPro and similar) into 20-second 720p clips, each about 8 MB:

```bash
for f in GX*.MP4; do
  ffmpeg -hide_banner -loglevel error -i "$f" -map 0:v:0 -map '0:a:0?' \
    -vf scale=-2:720 -c:v libx264 -preset veryfast -crf 23 -maxrate 3M -bufsize 6M \
    -pix_fmt yuv420p -force_key_frames 'expr:gte(t,n_forced*20)' -c:a aac -b:a 96k \
    -f segment -segment_time 20 -reset_timestamps 1 \
    -segment_format_options movflags=+faststart "${f%.MP4}_%02d.mp4"
done
```

`movflags=+faststart` moves the index to the front so playback starts before the whole file arrives. At ~8 MB a clip, 100 clips use about 0.8 GB of the shared quota.

### Video Stats

The gallery counts, per clip, how often it is started and how often it is watched to the end (at least 90% actually played, so skipping to the end doesn't count). It sends one `POST /api/video-stats` per event per page view; no cookies or viewer details are stored. `/admin/photos/` shows the counts under each video.

Setup: Storage & Databases → D1 → Create database (for example `club-stats`; one database serves every club). Then in the Pages project → Settings → Bindings, add a D1 binding named `VIDEO_STATS` to it and redeploy. The table is created on first use. Without the binding the beacons are ignored and the admin page shows no counts. D1's free tier (100k writes a day) is plenty.

### Choosing Which Videos Show First

`hatch run video-looks -- --tenant colm` grabs three tiny frames from every uploaded clip (seeking over HTTP, so clips aren't downloaded whole) and writes a small visual fingerprint per clip to `public/data/video-looks.json`; commit it. Rerun after big uploads. In `/admin/photos/`, **Rank videos by variety and views** reorders the event's videos: each next clip is the one furthest from those already picked, nudged up by plays and more by watches to the end. With no views yet it is pure variety. The site also reruns this ranking on its own: the first gallery play at least a week after the last ranking reorders every event (a week with no plays changes nothing). Clips marked "Shown first" are the ones the gallery shows before "Show all". Clips uploaded after the last `video-looks` run count as different from everything.

## Records Data

For the CSV and JSON formats, where each club's records live, and how to add records from another source, see [DATA.md](DATA.md).

## License

MIT
