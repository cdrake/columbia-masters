// POST /api/video-stats — public beacon from the gallery: {"key", "event": "play" | "complete"}.
// Counts go to D1 (VIDEO_STATS); nothing about the viewer is stored. Always 204 so
// a missing binding or bad body never shows up as an error in the gallery.
// The first play each week also re-ranks every event's videos (variety + views), since
// Pages has no cron; a week with no plays has no new data to rank on anyway.
// shortcut: no rate limit, so anyone can inflate counts; add one if numbers start to matter.

import { reorderVideos } from "../../shared/photos";
import { rankVideos, type VideoLooks } from "../../shared/video-rank";
import { parseBeacon } from "../../shared/video-stats";
import { r2Store } from "./_photo-store";
import { claimWeeklyRank, countEvent, releaseWeeklyRank, readStats, type D1Database } from "./_video-stats-db";
import type { R2Bucket } from "./admin/_lib";

interface Env {
  TENANT: string;
  VIDEO_STATS?: D1Database;
  PHOTOS?: R2Bucket;
  ASSETS: { fetch(url: URL): Promise<Response> };
}

interface Context {
  request: Request;
  env: Env;
  waitUntil(work: Promise<unknown>): void;
}

async function weeklyRank(env: Env, db: D1Database, bucket: R2Bucket, url: string) {
  if (!(await claimWeeklyRank(db, env.TENANT))) return;
  const res = await env.ASSETS.fetch(new URL("/data/video-looks.json", url));
  const looks: VideoLooks = res.ok ? await res.json() : {};
  const stats = await readStats(db, env.TENANT);
  const result = await reorderVideos(r2Store(bucket), env.TENANT, (keys) => rankVideos(keys, looks, stats));
  if ("status" in result) throw new Error(`reorder failed: ${result.status}`);
}

export const onRequestPost = async (context: Context) => {
  const { request, env } = context;
  let beacon = null;
  try {
    beacon = parseBeacon(env.TENANT, JSON.parse(await request.text()));
  } catch {
    // not JSON
  }
  if (beacon && env.VIDEO_STATS) {
    await countEvent(env.VIDEO_STATS, beacon.key, beacon.event);
    const db = env.VIDEO_STATS;
    if (env.PHOTOS)
      context.waitUntil(
        weeklyRank(env, db, env.PHOTOS, request.url).catch(async (e) => {
          console.error("weekly rank", e);
          await releaseWeeklyRank(db, env.TENANT);
        })
      );
  }
  return new Response(null, { status: 204 });
};
