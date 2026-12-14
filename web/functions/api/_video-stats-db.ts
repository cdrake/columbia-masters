// D1 access for video play counts (binding VIDEO_STATS). Files starting with "_" are not routes.

import type { VideoStats } from "../../shared/video-stats";

/** The few D1 binding methods used here (avoids a workers-types dependency). */
interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  run(): Promise<{ meta: { changes: number } }>;
  all<T>(): Promise<{ results: T[] }>;
}
export interface D1Database {
  prepare(sql: string): D1Statement;
}

let tableReady = false;

// Created on first use so setup is just "create a database and bind it".
async function ensureTable(db: D1Database) {
  if (tableReady) return;
  await db
    .prepare(
      "CREATE TABLE IF NOT EXISTS video_stats (key TEXT PRIMARY KEY, plays INTEGER NOT NULL DEFAULT 0, completions INTEGER NOT NULL DEFAULT 0)"
    )
    .run();
  await db.prepare("CREATE TABLE IF NOT EXISTS video_rank (tenant TEXT PRIMARY KEY, ranked_at INTEGER NOT NULL)").run();
  tableReady = true;
}

export async function countEvent(db: D1Database, key: string, event: "play" | "complete") {
  await ensureTable(db);
  const [plays, completions] = event === "play" ? [1, 0] : [0, 1];
  await db
    .prepare(
      "INSERT INTO video_stats (key, plays, completions) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET plays = plays + excluded.plays, completions = completions + excluded.completions"
    )
    .bind(key, plays, completions)
    .run();
}

export async function readStats(db: D1Database, tenant: string): Promise<VideoStats> {
  await ensureTable(db);
  const { results } = await db
    .prepare("SELECT key, plays, completions FROM video_stats WHERE key LIKE ?1")
    .bind(`${tenant}/%`)
    .all<{ key: string; plays: number; completions: number }>();
  return Object.fromEntries(results.map(({ key, plays, completions }) => [key, { plays, completions }]));
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** True for exactly one caller per tenant per week: the upsert only changes a row a week old. */
export async function claimWeeklyRank(db: D1Database, tenant: string, now = Date.now()): Promise<boolean> {
  await ensureTable(db);
  const { meta } = await db
    .prepare(
      "INSERT INTO video_rank (tenant, ranked_at) VALUES (?1, ?2) ON CONFLICT(tenant) DO UPDATE SET ranked_at = excluded.ranked_at WHERE ranked_at <= ?3"
    )
    .bind(tenant, now, now - WEEK_MS)
    .run();
  return meta.changes > 0;
}

/** Give the week back when the ranking failed, so the next play retries it. */
export async function releaseWeeklyRank(db: D1Database, tenant: string) {
  await db.prepare("UPDATE video_rank SET ranked_at = 0 WHERE tenant = ?1").bind(tenant).run();
}
