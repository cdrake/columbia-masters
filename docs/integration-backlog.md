# Integration Backlog

Ideas for integrating the club site with external services. Everything here should
follow the modular, opt-in pattern we used for Club Assistant: a per-tenant config
block (in `tenants/<slug>/tenant.json`) that renders nothing for clubs that don't
enable it, so other clubs can switch each integration on if they want it.

Status legend: **Done** · **Next** (actively considering) · **Idea** (parked).

## Club Assistant

The club's registration / membership platform. No public API, so integrations are
deep links into Club Assistant pages (and curated data), not live sync.

- **Done — Registration CTA.** Hero "Register with Club Assistant" button + footer
  "Register / Membership" link, driven by `clubAssistant.registrationUrl`.
- **Done — Member login / "My Account" portal link.** Footer "Member Login" link via
  `clubAssistant.memberLoginUrl`, pointing at the Club Assistant sign-in portal
  (`/clubs/` — members select the club and log in). A club-specific deep link could
  replace it later if one is found.
- **Idea — Meet registration links on events.** Link the club's meets (e.g. Cola
  Classic) to their Club Assistant meet pages / entry forms. Overlaps with the parked
  calendar work below.
- **Idea — Team store / apparel.** Link to the Club Assistant merchandise store (the
  club already does apparel orders).
- **Idea — Donations / support the team.** Link to a Club Assistant donation form.
- **Idea — Event / clinic / social sign-ups.** Club Assistant event registration for
  non-meet team events (stroke clinics, socials, volunteer slots).
- **Idea — Membership-option deep links.** Buttons for the specific registration
  options Amanda configured (new member, 30-day guest/trial, renewal) rather than one
  generic link.
- **Idea — Meet results links.** Link out to Club Assistant results pages.
- **Idea — Pay dues / invoice link** for existing members; **SwimPhone** link for
  athletes.

## Calendar / Events (parked)

Design captured, implementation paused mid-build (nothing committed).

- Aggregate + dedupe events from the Sheet **Events** tab and an optional **Meets**
  tab (Club Assistant meets), by normalized title + date.
- Per-event **"Add to Calendar"** (Google + downloadable `.ics`).
- **Subscribe** feed: a static `events.ics` emitted at build time (rebuild-time
  freshness), surfaced via a "Subscribe to calendar" (webcal) button.
- Shared pure module (`web/src/events-util.ts`) so build + runtime use one
  implementation for aggregation and `.ics` output.

## Other integrations

- **Maps & directions.** Google Maps embed + "Get Directions" links for the Drew and
  each practice location. Low effort, high value; addresses already in config.
- **USMS membership CTA.** "Join / verify your USMS membership" deep link (required to
  swim); optionally link swimmers in the Records table to their USMS results.
- **Cloudflare Web Analytics.** Privacy-friendly traffic stats; one snippet, already on
  Cloudflare Pages.
- **Strava club widget.** Embed recent activity for the linked Strava club.
- **Contact / interest form.** Replace the "email the registrar" FAQ answer with a real
  no-backend form that routes to the registrar.
- **Instagram / Facebook feed.** Surface recent @billssc_mastersswim posts (needs API
  tokens or a third-party widget — fussier).
- **Drew Wellness Center.** Facility info / day-pass / hours link (Drew membership also
  required).
