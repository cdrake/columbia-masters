# `_template`: a minimal club

A club with every optional feature off. The data pipeline skips folders starting with `_`,
so this one is never scraped or deployed. `TENANT=_template npm run build` checks that a
plain club still builds and renders cleanly.

To launch a real club, follow [ONBOARDING.md](../../ONBOARDING.md).

Optional `tenant.json` fields left out here, each documented in the [README](../../README.md):

| Field | Turns on |
|-------|----------|
| `clubAssistantId` | Club Assistant registration and member-login links ("Enabling Club Assistant") |
| `clubAssistantUrls` | Custom URLs for those links, if the defaults don't fit |
| `teamStore` | Team store login button ("Team Store Button") |
| `documents` | Footer links such as a bylaws PDF |
| `sheet.gids.faq` | The FAQ Sheet tab ("Adding the FAQ Tab") |
| `timeZone` | Non-Eastern clubs: which events count as upcoming |
