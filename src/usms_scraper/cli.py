"""Command-line interface for the swim club sites' records and content pipeline.

Nothing here loads usms.org pages. Records are built from the CSVs already in data/csv;
the old Selenium scraper and nationwide crawl have been removed (see git history for
them).
"""

import argparse
import csv
import json
import logging
import shutil
import sys
from datetime import date
from pathlib import Path

from .gallery import build_index, create_event_folder, init_from_records
from .locations import build_index as build_locations_index, create_location_folder
from .sheet_sync import agent_links, sync_index_links, sync_tenant
from .tenants import Tenant, load_tenant, load_tenants
from .transformer import (
    transform_multiple_csvs,
    generate_firebase_import,
    generate_ndjson,
    transform_record,
)


def setup_logging(verbose: bool = False) -> None:
    """Configure logging."""
    level = logging.DEBUG if verbose else logging.INFO
    logging.basicConfig(
        level=level,
        format="%(asctime)s [%(levelname)s] %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )


def cmd_transform(args: argparse.Namespace) -> int:
    """Run the transform command."""
    input_path = Path(args.input)
    output_dir = Path(args.output)

    try:
        if input_path.is_file():
            csv_files = [input_path]
        elif input_path.is_dir():
            csv_files = list(input_path.glob("*.csv"))
            if not csv_files:
                logging.error(f"No CSV files found in {input_path}")
                return 1
        else:
            logging.error(f"Input path does not exist: {input_path}")
            return 1

        logging.info(f"Transforming {len(csv_files)} CSV file(s)...")

        combined_path = output_dir / f"{args.team}_all_records.json" if args.combine else None

        all_records = transform_multiple_csvs(
            csv_paths=csv_files,
            output_dir=output_dir,
            combined_output=combined_path,
            pretty=not args.minify,
        )

        combined_records = []
        for records in all_records.values():
            combined_records.extend(records)

        if args.firebase:
            firebase_path = output_dir / f"{args.team}_firebase_import.json"
            generate_firebase_import(combined_records, firebase_path)

        if args.ndjson:
            ndjson_path = output_dir / f"{args.team}_records.ndjson"
            generate_ndjson(combined_records, ndjson_path)

        logging.info(f"Transformation complete. Output in {output_dir}")
        return 0

    except Exception as e:
        logging.error(f"Transform failed: {e}")
        return 1


def _records_api(domain: str) -> dict:
    """index.json entry describing the GET /api/records query endpoint (web/functions)."""
    return {
        "url": f"{domain}/api/records",
        "method": "GET",
        "description": (
            "Query the records instead of downloading the whole file. Rows are each season's "
            "top time per event/course/gender/age group; best=true returns only all-time bests. "
            "Responds with {team, query, total, count, records}."
        ),
        "parameters": {
            "event": "Distance and/or stroke, e.g. '50 free', '200 IM', 'backstroke'",
            "course": "scy, scm or lcm",
            "gender": "men or women",
            "ageGroup": "USMS age group, e.g. '40-44' (or age=42)",
            "year": "Four-digit season year",
            "swimmer": "Case-insensitive name substring",
            "meet": "Case-insensitive meet-name substring",
            "best": "true for only the fastest matching swim per event/course/gender/age group",
            "limit": "Max rows, 1-1000 (default 100)",
        },
        "examples": [
            f"{domain}/api/records?event=50+free&course=scy&gender=women&best=true",
            f"{domain}/api/records?swimmer=smith",
        ],
    }


def _new_data_index(tenant: Tenant, record_count: int) -> dict:
    """Create a fresh data index.json from tenant config."""
    if tenant.is_lmsc:
        return _new_lmsc_data_index(tenant, record_count)
    c = tenant.raw
    city_region = f"{c['address']['city']}, {c['address']['region']}"
    return {
        "name": f"{tenant.name} ({tenant.team_code}) — Team Records",
        "description": (
            f"Top times and team records for {tenant.team_code}, a US Masters Swimming club "
            f"in {city_region}. Each record represents the fastest time by a "
            f"{tenant.team_code} swimmer in a given event, course, gender, and age group."
        ),
        "organization": {
            "name": tenant.name,
            "teamCode": tenant.team_code,
            "location": city_region,
            "website": tenant.domain,
        },
        "datasets": [
            {
                "name": "All Team Records",
                "url": f"{tenant.domain}/data/{tenant.team_code}_all_records.json",
                "format": "JSON array",
                "records": record_count,
                "description": (
                    f"All {tenant.team_code} top times across every course, event, "
                    f"gender, and age group."
                ),
                "schema": {
                    "id": "Deterministic key: {team}_{event}_{course}_{gender}_{ageGroup}",
                    "team": f"USMS team code (always {tenant.team_code})",
                    "event": "Event name, e.g. '100 Y Freestyle'",
                    "course": (
                        "Pool course: scy (Short Course Yards), scm (Short Course Meters), "
                        "or lcm (Long Course Meters)"
                    ),
                    "gender": "men or women",
                    "ageGroup": "USMS age group, e.g. '25-29', '30-34'",
                    "time": "Formatted swim time, e.g. '1:01.29'",
                    "timeInSeconds": "Numeric time in seconds for sorting/comparison",
                    "swimmer": "Swimmer's full name",
                    "swimmerId": "Permanent USMS member ID (null for older records)",
                    "date": "Date of the swim (ISO string or null)",
                    "meet": "Name of the meet where the time was recorded",
                    "year": "Year the time was recorded",
                },
            }
        ],
        "api": _records_api(tenant.domain),
        **agent_links(tenant.domain),
        "source": "US Masters Swimming (usms.org) top times database",
    }


def _new_lmsc_data_index(tenant: Tenant, record_count: int) -> dict:
    """index.json for a state/LMSC site: every club's fastest swim per season."""
    index = _new_data_index_common(tenant, record_count)
    state = tenant.lmsc_name
    index["name"] = f"{tenant.name} — {state} Records"
    index["description"] = (
        f"The fastest swim by a {state} US Masters Swimming member in each event, course, "
        f"gender, and age group for every season since {tenant.start_year}, across every "
        f"{state} club."
    )
    index["organization"]["location"] = state
    dataset = index["datasets"][0]
    dataset["name"] = f"{state} Records"
    dataset["description"] = (
        f"Each season's {state} #1 time per course, event, gender, and age group."
    )
    dataset["schema"]["team"] = "USMS club code of the swimmer, e.g. 'COLM'"
    return index


def _new_data_index_common(tenant: Tenant, record_count: int) -> dict:
    """Club-shaped index fields that don't depend on a home pool address."""
    return {
        "name": "",
        "description": "",
        "organization": {
            "name": tenant.name,
            "teamCode": tenant.team_code,
            "location": "",
            "website": tenant.domain,
        },
        "datasets": [
            {
                "name": "",
                "url": f"{tenant.domain}/data/{tenant.team_code}_all_records.json",
                "format": "JSON array",
                "records": record_count,
                "description": "",
                "schema": {
                    "id": "Key: {team}_{event}_{course}_{gender}_{ageGroup}",
                    "team": "",
                    "event": "Event name, e.g. '100 Y Freestyle'",
                    "course": (
                        "Pool course: scy (Short Course Yards), scm (Short Course Meters), "
                        "or lcm (Long Course Meters)"
                    ),
                    "gender": "men or women",
                    "ageGroup": "USMS age group, e.g. '25-29', '30-34'",
                    "time": "Formatted swim time, e.g. '1:01.29'",
                    "timeInSeconds": "Numeric time in seconds for sorting/comparison",
                    "swimmer": "Swimmer's full name",
                    "swimmerId": "Permanent USMS member ID (null for older records)",
                    "date": "Date of the swim (ISO string or null)",
                    "meet": "Name of the meet where the time was recorded",
                    "year": "Year the time was recorded",
                },
            }
        ],
        "api": _records_api(tenant.domain),
        **agent_links(tenant.domain),
        "source": "US Masters Swimming (usms.org) top times database",
    }


def _publish_lmsc_records(tenant: Tenant) -> int:
    """Publish a state site's records from the LMSC top-10 CSVs in data/csv/usms.

    Keeps only rank 1 (the state's fastest swim per season/event/course/gender/age group)
    and writes compact JSON; a no-op when the output is unchanged.
    """
    csv_files = sorted(tenant.lmsc_csv_dir.glob("*_top10.csv"))
    if not csv_files:
        raise FileNotFoundError(f"No LMSC top-10 CSVs in {tenant.lmsc_csv_dir}")
    records = []
    for csv_path in csv_files:
        with open(csv_path, encoding="utf-8") as f:
            for row in csv.DictReader(f):
                if row.get("rank", "").strip() != "1":
                    continue
                record = transform_record(row)
                if record:
                    records.append(record.to_dict())
    tenant.web_data_dir.mkdir(parents=True, exist_ok=True)
    dest = tenant.web_data_dir / f"{tenant.team_code}_all_records.json"
    payload = json.dumps(records, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    changed = not dest.exists() or dest.read_bytes() != payload
    if changed:
        dest.write_bytes(payload)
        logging.info(f"  Updated website data: {dest} ({len(records)} records)")
    else:
        logging.info(f"  Website data unchanged: {dest}")
    _update_data_index(tenant.web_data_dir, len(records), tenant, changed)
    _publish_lmsc_clubs(tenant)
    return len(records)


# Codes for unattached swimmers in the LMSC CSVs, not clubs.
UNATTACHED_CODES = {"UNAT", "UC55"}


def _write_if_changed(dest: Path, payload: bytes) -> bool:
    if dest.exists() and dest.read_bytes() == payload:
        return False
    dest.write_bytes(payload)
    return True


def _publish_lmsc_clubs(tenant: Tenant) -> None:
    """Publish each club's records (data/clubs/<CODE>.json) and the directory (data/clubs.json).

    Source is each club's own top-10 CSVs in data/csv/usms. The directory merges the seasons
    with names/cities/urls from tenant.json `clubs`; files are only rewritten when they change.
    """
    by_club: dict[str, list[dict]] = {}
    for csv_path in sorted(tenant.lmsc_club_csv_dir.glob("*_records.csv")):
        with open(csv_path, encoding="utf-8") as f:
            for row in csv.DictReader(f):
                code = row.get("team", "").strip()
                if not code or code in UNATTACHED_CODES:
                    continue
                record = transform_record(row)
                if record:
                    by_club.setdefault(code, []).append(record.to_dict())
    if not by_club:
        logging.warning(f"  No club records in {tenant.lmsc_club_csv_dir}")
        return

    clubs_dir = tenant.web_data_dir / "clubs"
    clubs_dir.mkdir(parents=True, exist_ok=True)
    known = {c["code"]: c for c in tenant.raw.get("clubs", [])}
    directory = []
    changed = 0
    for code, records in sorted(by_club.items()):
        payload = json.dumps(records, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        changed += _write_if_changed(clubs_dir / f"{code}.json", payload)
        seasons = sorted({int(r["year"]) for r in records})
        entry = {k: v for k, v in known.get(code, {}).items() if k != "code"}
        directory.append(
            {
                "code": code,
                **entry,
                "firstYear": seasons[0],
                "lastYear": seasons[-1],
                "seasons": len(seasons),
                "records": len(records),
            }
        )
    # Clubs USMS lists as active but with no top times yet still get a directory card.
    for code, entry in known.items():
        if entry.get("active") and code not in by_club:
            extra = {k: v for k, v in entry.items() if k != "code"}
            empty = {"firstYear": 0, "lastYear": 0, "seasons": 0, "records": 0}
            directory.append({"code": code, **extra, **empty})
    directory.sort(key=lambda d: d["code"])
    for stale in clubs_dir.glob("*.json"):
        if stale.stem not in by_club:
            stale.unlink()
            changed += 1
    payload = (json.dumps({"clubs": directory}, indent=2, ensure_ascii=False) + "\n").encode()
    changed += _write_if_changed(tenant.web_data_dir / "clubs.json", payload)
    logging.info(
        f"  Club records: {len(directory)} club(s), "
        f"{sum(d['records'] for d in directory)} records, {changed} file(s) updated"
    )


def _update_data_index(
    web_data_dir: Path,
    record_count: int,
    tenant: Tenant | None = None,
    records_changed: bool = True,
) -> None:
    """Update records count and lastUpdated in index.json, creating it from tenant if missing.

    lastUpdated is the date the published records last changed, so republishing identical
    records (e.g. `refresh --full`) leaves index.json untouched.
    """
    index_path = web_data_dir / "index.json"
    if index_path.exists():
        with open(index_path, "r", encoding="utf-8") as f:
            index = json.load(f)
        counts = [d.get("records") for d in index.get("datasets", [])]
        if not records_changed and all(c == record_count for c in counts):
            logging.info(f"  {index_path} unchanged (records: {record_count})")
            return
    elif tenant is not None:
        index = _new_data_index(tenant, record_count)
    else:
        return
    for dataset in index.get("datasets", []):
        dataset["records"] = record_count
    index["lastUpdated"] = date.today().isoformat()
    with open(index_path, "w", encoding="utf-8") as f:
        json.dump(index, f, indent=2, ensure_ascii=False)
        f.write("\n")
    logging.info(f"  Updated {index_path} (records: {record_count}, date: {index['lastUpdated']})")


def _publish_records(
    team: str,
    csv_dir: Path,
    json_dir: Path,
    web_data_dir: Path,
    firebase: bool = False,
    tenant: Tenant | None = None,
) -> int:
    """Transform all CSVs and copy the combined JSON to the web data dir. Returns record count."""
    csv_files = list(csv_dir.glob("*.csv"))
    if not csv_files:
        raise FileNotFoundError(f"No CSV files found in {csv_dir}")

    logging.info(f"Transforming {len(csv_files)} CSV file(s)...")
    json_dir.mkdir(parents=True, exist_ok=True)

    combined_path = json_dir / f"{team}_all_records.json"
    all_records = transform_multiple_csvs(
        csv_paths=csv_files,
        output_dir=json_dir,
        combined_output=combined_path,
        pretty=True,
    )

    combined_records = []
    for records in all_records.values():
        combined_records.extend(records)

    if firebase:
        firebase_path = json_dir / f"{team}_firebase_import.json"
        generate_firebase_import(combined_records, firebase_path)
        logging.info(f"  Firebase import: {firebase_path}")

    logging.info(f"  Transform complete. Output in {json_dir}")

    web_data_dir.mkdir(parents=True, exist_ok=True)
    dest = web_data_dir / combined_path.name
    records_changed = not dest.exists() or dest.read_bytes() != combined_path.read_bytes()
    if records_changed:
        shutil.copy2(combined_path, dest)
        logging.info(f"  Updated website data: {dest}")
    else:
        logging.info(f"  Website data unchanged: {dest}")

    _update_data_index(web_data_dir, len(combined_records), tenant, records_changed)

    return len(combined_records)


def cmd_refresh(args: argparse.Namespace) -> int:
    """One-shot: rebuild records JSON + gallery/locations indexes for all tenants (or one).

    Works only from files already in the repo (data/csv, the gallery and locations folders)
    plus each club's Google Sheet; it makes no requests to usms.org. Idempotent: a no-op when
    nothing changed.
    """
    if args.tenant:
        tenants = [load_tenant(args.tenant)]
    else:
        tenants = load_tenants()
    if not tenants:
        logging.error("No tenants found under tenants/")
        return 1

    failures: list[str] = []

    for tenant in tenants:
        logging.info(f"=== {tenant.slug} ({tenant.team_code}) ===")
        try:
            if tenant.is_lmsc:
                # State sites publish from the LMSC top-10 CSVs in data/csv/usms and have no
                # Sheet yet.
                _publish_lmsc_records(tenant)
                continue

            records_json = tenant.web_data_dir / f"{tenant.team_code}_all_records.json"
            if args.full or not records_json.exists():
                _publish_records(
                    team=tenant.team_code,
                    csv_dir=tenant.csv_dir,
                    json_dir=tenant.json_dir,
                    web_data_dir=tenant.web_data_dir,
                    tenant=tenant,
                )
            else:
                logging.info("  Records already published — skipping transform (use --full).")

            if tenant.gallery_dir.exists():
                _write_gallery_index(tenant.gallery_dir)
            if tenant.locations_dir.exists():
                _write_locations_index(tenant.locations_dir)

            # Sheet → content/fallback/*.json (static HTML, JSON-LD, llms.txt). A Sheet
            # outage keeps the last snapshot and doesn't fail the refresh.
            if not args.skip_sheet:
                sync_tenant(tenant)
            else:
                sync_index_links(tenant)

        except Exception as e:
            logging.error(f"  {tenant.slug} failed: {e}")
            failures.append(tenant.slug)

    ok = len(tenants) - len(failures)
    logging.info(f"Refresh complete: {ok}/{len(tenants)} tenant(s) OK")
    if failures:
        logging.error(f"Failed tenants: {', '.join(failures)}")
        return 1
    return 0


def cmd_sync_content(args: argparse.Namespace) -> int:
    """Snapshot the Google Sheet(s) into content/fallback/*.json; no-op when unchanged."""
    from .sheet_sync import run

    return run(args.tenant)


def cmd_publish(args: argparse.Namespace) -> int:
    """Transform existing CSVs and copy JSON to the web public data directory."""
    if args.tenant and load_tenant(args.tenant).is_lmsc:
        logging.error(f"{args.tenant} is a state site; it publishes via `refresh` from data/csv/usms")
        return 1
    tenant = load_tenant(args.tenant) if args.tenant else None
    team = args.team or (tenant.team_code if tenant else None)
    if not team:
        logging.error("Provide --team or --tenant")
        return 1
    csv_dir = (
        Path(args.csv_input)
        if args.csv_input
        else (tenant.csv_dir if tenant else Path("./data/csv"))
    )
    json_dir = (
        Path(args.json_output)
        if args.json_output
        else (tenant.json_dir if tenant else Path("./data/json"))
    )
    web_data_dir = (
        Path(args.web_data) if args.web_data else (tenant.web_data_dir if tenant else None)
    )
    if web_data_dir is None:
        logging.error("Provide --web-data or --tenant")
        return 1

    try:
        count = _publish_records(
            team=team,
            csv_dir=csv_dir,
            json_dir=json_dir,
            web_data_dir=web_data_dir,
            firebase=args.firebase,
            tenant=tenant,
        )
        logging.info(f"  Total records: {count}")
        return 0
    except Exception as e:
        logging.error(f"Publish failed: {e}")
        return 1


def _tenant_dir(args: argparse.Namespace, attr: str, override: str | None) -> Path:
    """Resolve a directory from an explicit flag or the --tenant registry entry."""
    if override:
        return Path(override)
    tenant = load_tenant(args.tenant)
    return getattr(tenant, attr)


def cmd_gallery_init(args: argparse.Namespace) -> int:
    """Scan meet names from CSVs and create a gallery folder for each."""
    gallery_dir = _tenant_dir(args, "gallery_dir", args.gallery_dir)
    csv_dir = _tenant_dir(args, "csv_dir", args.csv_input)

    if not csv_dir.exists():
        logging.error(f"CSV directory not found: {csv_dir}")
        return 1

    gallery_dir.mkdir(parents=True, exist_ok=True)
    logging.info(f"Initializing gallery folders from {csv_dir}...")
    folders = init_from_records(gallery_dir, csv_dir)
    logging.info(f"Done. {len(folders)} event folder(s) in {gallery_dir}")

    # Auto-generate index
    _write_gallery_index(gallery_dir)
    return 0


def cmd_gallery_add(args: argparse.Namespace) -> int:
    """Add a gallery event folder (for social events or manual meets)."""
    gallery_dir = _tenant_dir(args, "gallery_dir", args.gallery_dir)
    gallery_dir.mkdir(parents=True, exist_ok=True)

    folder = create_event_folder(
        gallery_dir,
        name=args.name,
        date=args.date or "",
        description=args.description or "",
        event_type=args.type,
        course=args.course or "",
    )
    logging.info(f"Event folder ready: {folder}")
    logging.info("Drop images into this folder, then run: hatch run gallery-index")

    # Auto-generate index
    _write_gallery_index(gallery_dir)
    return 0


def cmd_gallery_index(args: argparse.Namespace) -> int:
    """Scan gallery folders and regenerate index.json."""
    gallery_dir = _tenant_dir(args, "gallery_dir", args.gallery_dir)

    if not gallery_dir.exists():
        logging.error(f"Gallery directory not found: {gallery_dir}")
        return 1

    _write_gallery_index(gallery_dir)
    return 0


def cmd_video_looks(args: argparse.Namespace) -> int:
    """Fingerprint each uploaded gallery video so the photo admin can pick a varied set."""
    from .video_looks import write_video_looks

    return 0 if write_video_looks(load_tenant(args.tenant)) else 1


def _write_gallery_index(gallery_dir: Path) -> None:
    """Build and write the gallery index.json."""
    index = build_index(gallery_dir)
    index_path = gallery_dir / "index.json"
    with open(index_path, "w", encoding="utf-8") as f:
        json.dump(index, f, indent=2, ensure_ascii=False)
        f.write("\n")

    total_photos = sum(len(e["photos"]) for e in index["events"])
    logging.info(
        f"Gallery index: {len(index['events'])} event(s), {total_photos} photo(s) → {index_path}"
    )


def cmd_locations_add(args: argparse.Namespace) -> int:
    """Create a location folder for practice location images."""
    locations_dir = _tenant_dir(args, "locations_dir", args.locations_dir)
    locations_dir.mkdir(parents=True, exist_ok=True)
    create_location_folder(locations_dir, args.name)
    _write_locations_index(locations_dir)
    return 0


def cmd_locations_index(args: argparse.Namespace) -> int:
    """Scan location folders and regenerate locations/index.json."""
    locations_dir = _tenant_dir(args, "locations_dir", args.locations_dir)
    if not locations_dir.exists():
        logging.error(f"Locations directory not found: {locations_dir}")
        return 1
    _write_locations_index(locations_dir)
    return 0


def _write_locations_index(locations_dir: Path) -> None:
    """Build and write the locations index.json."""
    index = build_locations_index(locations_dir)
    index_path = locations_dir / "index.json"
    with open(index_path, "w", encoding="utf-8") as f:
        json.dump(index, f, indent=2, ensure_ascii=False)
        f.write("\n")
    total_photos = sum(len(loc["photos"]) for loc in index["locations"])
    logging.info(
        f"Locations index: {len(index['locations'])} location(s), "
        f"{total_photos} photo(s) → {index_path}"
    )


def main() -> int:
    """Main entry point."""
    parser = argparse.ArgumentParser(
        description="Build the swim club sites' records and content from repo data",
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="""
Examples:
  # Rebuild every club's records JSON and indexes (no usms.org requests)
  usms-scraper refresh

  # One club, without the Google Sheet snapshot
  usms-scraper refresh --tenant colm --skip-sheet

  # Transform CSVs to JSON
  usms-scraper transform --input ./data/csv --output ./data/json --team COLM
        """,
    )

    parser.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")

    subparsers = parser.add_subparsers(dest="command", required=True)

    # Transform command
    transform_parser = subparsers.add_parser("transform", help="Transform CSV to JSON")
    transform_parser.add_argument("--input", "-i", required=True, help="Input CSV file or dir")
    transform_parser.add_argument(
        "--output", "-o", default="./output/json", help="Output directory for JSON"
    )
    transform_parser.add_argument(
        "--team", "-t", default="team", help="Team code for output filenames"
    )
    transform_parser.add_argument(
        "--combine", "-c", action="store_true", help="Create combined JSON file"
    )
    transform_parser.add_argument(
        "--firebase", "-f", action="store_true", help="Generate Firebase import format"
    )
    transform_parser.add_argument(
        "--ndjson", "-n", action="store_true", help="Generate NDJSON format"
    )
    transform_parser.add_argument("--minify", "-m", action="store_true", help="Minify JSON output")
    transform_parser.add_argument(
        "-v", "--verbose", action="store_true", help="Enable debug logging"
    )
    transform_parser.set_defaults(func=cmd_transform)

    # Publish command (transform + copy to web)
    publish_parser = subparsers.add_parser(
        "publish", help="Transform existing CSVs and copy JSON to the website"
    )
    publish_parser.add_argument(
        "--tenant", default=None, help="Tenant slug — resolves team/paths from tenants/"
    )
    publish_parser.add_argument("--team", "-t", default=None, help="Team code (e.g., COLM)")
    publish_parser.add_argument(
        "--csv-input", default=None, help="Directory containing CSV files (default: tenant's)"
    )
    publish_parser.add_argument(
        "--json-output", default=None, help="Output directory for JSON (default: tenant's)"
    )
    publish_parser.add_argument(
        "--web-data",
        default=None,
        help="Web public data directory (default: tenant's)",
    )
    publish_parser.add_argument(
        "--firebase", "-f", action="store_true", help="Generate Firebase import format"
    )
    publish_parser.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")
    publish_parser.set_defaults(func=cmd_publish)

    # Gallery init command
    gi_parser = subparsers.add_parser(
        "gallery-init", help="Create gallery folders from existing meet records"
    )
    gi_parser.add_argument("--tenant", default="colm", help="Tenant slug (default: colm)")
    gi_parser.add_argument(
        "--csv-input", default=None, help="Directory containing record CSVs (default: tenant's)"
    )
    gi_parser.add_argument(
        "--gallery-dir",
        default=None,
        help="Gallery directory (default: tenant's)",
    )
    gi_parser.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")
    gi_parser.set_defaults(func=cmd_gallery_init)

    # Gallery add command
    ga_parser = subparsers.add_parser(
        "gallery-add", help="Add a gallery event folder (meets or social events)"
    )
    ga_parser.add_argument("--name", "-n", required=True, help="Event name")
    ga_parser.add_argument("--date", "-d", default="", help="Event date (YYYY-MM-DD)")
    ga_parser.add_argument("--description", default="", help="Event description")
    ga_parser.add_argument(
        "--type",
        default="social",
        choices=["meet", "social"],
        help="Event type (default: social)",
    )
    ga_parser.add_argument("--course", default="", help="Course code (scy/scm/lcm) for meets")
    ga_parser.add_argument("--tenant", default="colm", help="Tenant slug (default: colm)")
    ga_parser.add_argument(
        "--gallery-dir",
        default=None,
        help="Gallery directory (default: tenant's)",
    )
    ga_parser.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")
    ga_parser.set_defaults(func=cmd_gallery_add)

    # Gallery index command
    gx_parser = subparsers.add_parser(
        "gallery-index", help="Regenerate gallery index.json from event folders"
    )
    gx_parser.add_argument("--tenant", default="colm", help="Tenant slug (default: colm)")
    gx_parser.add_argument(
        "--gallery-dir",
        default=None,
        help="Gallery directory (default: tenant's)",
    )
    gx_parser.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")
    gx_parser.set_defaults(func=cmd_gallery_index)

    vl_parser = subparsers.add_parser(
        "video-looks", help="Fingerprint uploaded gallery videos (public/data/video-looks.json)"
    )
    vl_parser.add_argument("--tenant", default="colm", help="Tenant slug (default: colm)")
    vl_parser.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")
    vl_parser.set_defaults(func=cmd_video_looks)

    # Locations add command
    la_parser = subparsers.add_parser(
        "locations-add", help="Create a practice location folder for images"
    )
    la_parser.add_argument("--name", "-n", required=True, help="Location name")
    la_parser.add_argument("--tenant", default="colm", help="Tenant slug (default: colm)")
    la_parser.add_argument(
        "--locations-dir",
        default=None,
        help="Locations directory (default: tenant's)",
    )
    la_parser.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")
    la_parser.set_defaults(func=cmd_locations_add)

    # Locations index command
    lx_parser = subparsers.add_parser(
        "locations-index", help="Regenerate locations/index.json from location folders"
    )
    lx_parser.add_argument("--tenant", default="colm", help="Tenant slug (default: colm)")
    lx_parser.add_argument(
        "--locations-dir",
        default=None,
        help="Locations directory (default: tenant's)",
    )
    lx_parser.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")
    lx_parser.set_defaults(func=cmd_locations_index)

    # Refresh command (one-shot across all tenants)
    refresh_parser = subparsers.add_parser(
        "refresh", help="Rebuild records JSON + indexes for all tenants (or one) from repo data"
    )
    refresh_parser.add_argument(
        "--tenant", default=None, help="Only refresh this tenant slug (default: all)"
    )
    refresh_parser.add_argument(
        "--full",
        action="store_true",
        help="Rebuild each club's records JSON from its CSVs even if already published",
    )
    refresh_parser.add_argument(
        "--skip-sheet",
        action="store_true",
        help="Don't snapshot the Google Sheet into content/fallback/",
    )
    refresh_parser.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")
    refresh_parser.set_defaults(func=cmd_refresh)

    # Sync-content command (Sheet snapshot only; stdlib, see sheet_sync.py)
    sync_parser = subparsers.add_parser(
        "sync-content",
        help="Snapshot each club's Google Sheet into tenants/<slug>/content/fallback/",
    )
    sync_parser.add_argument("--tenant", default=None, help="Only this tenant slug (default: all)")
    sync_parser.add_argument("-v", "--verbose", action="store_true", help="Enable debug logging")
    sync_parser.set_defaults(func=cmd_sync_content)

    args = parser.parse_args()
    setup_logging(args.verbose)

    return args.func(args)


if __name__ == "__main__":
    sys.exit(main())
