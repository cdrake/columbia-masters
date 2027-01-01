# Records Data

How swim records get from CSV files in this repo onto each club's site. Nothing in this
pipeline loads usms.org pages: the Selenium scraper and the nationwide crawl that used to
fill `data/csv` have been removed, and their scheduled workflows with them.
The CSVs already committed are the records each site shows until a new source is added
(for example a data feed from USMS).

## Where the data lives

| Path | What it holds |
| --- | --- |
| `data/csv/<slug>/<TEAM>_<course>_<year>_records.csv` | A club site's records, one file per course and season |
| `data/csv/usms/<lmscId>/lmsc_top10/<lmscId>_<course>_<year>_top10.csv` | A state (LMSC) site's top 10 per event, one file per course and season |
| `data/csv/usms/<lmscId>/<lmscId>_<course>_<year>_records.csv` | Each club's own top 10s inside that LMSC (the state site's club pages) |
| `data/json/<slug>/` | Transform output (intermediate, per file and combined) |
| `tenants/<slug>/public/data/<TEAM>_all_records.json` | What the site and `/api/records` serve |
| `tenants/<slug>/public/data/index.json` | Dataset index: record count, `lastUpdated`, API and agent links |

## CSV format

Every records CSV has the same columns:

```csv
team,event,course,gender,age_group,time,swimmer,date,meet,year,rank,swimmer_id
COLM,200 M Backstroke,LCM,M,70-74,3:20.40,Robert M Poiletman,,2015 Georgia LCM State Championships,2015,1,01GXA
```

- `course` is `SCY`, `SCM` or `LCM`; `gender` is `M` or `W`.
- `rank` is the place in that season's top 10. Club and state sites publish rank 1.
- `swimmer_id` is the swimmer's USMS ID where the source had one (blank otherwise).
- `date` may be blank.

Records from any other source work as long as they use these columns.

## Building the site data

```bash
hatch run refresh                             # every club: records JSON (if missing), indexes, Sheet snapshot
hatch run refresh -- --tenant colm --full     # rebuild one club's records JSON from its CSVs
hatch run refresh -- --skip-sheet             # leave the Google Sheet snapshot alone
hatch run publish -- --tenant colm            # transform one club's CSVs and copy the JSON to its site
hatch run transform --input ./data/csv/colm --output ./data/json/colm --team COLM --combine
```

`refresh` is idempotent: files are only rewritten when their content changes, and
`index.json`'s `lastUpdated` moves only when the published records change. State sites
(`"kind": "lmsc"` in `tenant.json`) always publish from `data/csv/usms/<lmscId>/`.

## Published JSON

`<TEAM>_all_records.json` is an array of records:

```json
{
  "id": "COLM_200_m_backstroke_lcm_men_70_74",
  "team": "COLM",
  "event": "200 M Backstroke",
  "course": "lcm",
  "gender": "men",
  "ageGroup": "70-74",
  "time": "3:20.40",
  "timeInSeconds": 200.4,
  "swimmer": "Robert M Poiletman",
  "swimmerId": "01GXA",
  "date": null,
  "meet": "2015 Georgia LCM State Championships",
  "year": "2015"
}
```

`GET /api/records` (see `web/functions/api/records.ts` and each site's `/openapi.json`)
queries the same file, so agents don't have to download all of it.

## LMSC IDs

`src/usms_scraper/lmscs.py` lists every USMS LMSC by ID. A club's `tenant.json` `lmscId`
comes from that table (South Carolina is `55`).
