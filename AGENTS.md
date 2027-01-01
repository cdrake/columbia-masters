# AGENTS.md

Guidance for coding agents (Codex, Claude Code, etc.) working in this repository. CLAUDE.md
carries the same content in more detail; keep the two in sync.

## Project Overview

Multi-tenant platform for US Masters Swimming club sites (first tenant: COLM). Two halves:

- **Python pipeline** (hatch project, `src/usms_scraper/`; the name is historical) transforms
  the records CSVs committed under `data/csv` to JSON, snapshots each club's Google Sheet, and
  rebuilds gallery/locations indexes per tenant. It never loads usms.org pages: the Selenium
  scraper, the nationwide crawl and their workflows have been removed. Don't add
  code that fetches usms.org; new records come from an agreed data source (see DATA.md).
- **Web app** (`web/`, vanilla TypeScript + Vite) builds one static club site per
  `TENANT=<slug>` from the tenant registry under `tenants/<slug>/`.

## Commands

```bash
hatch shell

# Per-club data refresh from repo data (idempotent; no network except the Google Sheet)
hatch run refresh                           # all tenants
hatch run refresh -- --tenant colm --full   # rebuild one club's records JSON from its CSVs

# Web
cd web && npm run build
TENANT=<slug> npm run dev

# Lint / test
ruff check src/ && ruff format src/
pytest
```

## Architecture

Pipeline per tenant: **data/csv/<slug>/ (or data/csv/usms/<lmscId>/ for state sites) → transform → tenants/<slug>/public/data/ → static build**.

- `src/usms_scraper/cli.py` — argparse CLI: `transform`, `publish`, `refresh`, `sync-content`,
  plus gallery/locations commands.
- `src/usms_scraper/lmscs.py` — `LMSCS` table (LMSC ID → name) for tenant.json `lmscId`.
- `src/usms_scraper/transformer.py` / `models.py` — CSV → `TeamRecord` JSON (camelCase,
  deterministic IDs `{team}_{event}_{course}_{gender}_{ageGroup}`).
- `src/usms_scraper/tenants.py` — tenant registry loader.
- `.github/workflows/sheet-sync.yml` — the only scheduled workflow: daily Google Sheet
  snapshot, committed only when it changed.

## Key Details

- Records CSV columns are shared (see DATA.md); `team` is the club code.
- `hatch run refresh` must stay idempotent.
- Swimmer pages (`tenant.json` `swimmerPages`) are off for every club; leave them off unless
  the club and USMS have agreed to per-swimmer pages.
- Ruff config: line-length 100, target Python 3.10.
- Optional `tenant.json` `teamStore` (validated in web/shared/team-store.ts) renders a POST login form in the footer and for Events rows whose url is `team-store`; agents get the store page + login via llms.txt and `/api/content` instead.
