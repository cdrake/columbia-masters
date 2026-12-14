// POST /api/video-stats — public beacon from the gallery: {"key", "event": "play" | "complete"}.
// Counts go to D1 (VIDEO_STATS); nothing about the viewer is stored. Always 204 so
// a missing binding or bad body never shows up as an error in the gallery.
// shortcut: no rate limit, so anyone can inflate counts; add one if numbers start to matter.

import { parseBeacon } from "../../shared/video-stats";
import { countEvent, type D1Database } from "./_video-stats-db";

interface Env {
  TENANT: string;
  VIDEO_STATS?: D1Database;
}

export const onRequestPost = async ({ request, env }: { request: Request; env: Env }) => {
  let beacon = null;
  try {
    beacon = parseBeacon(env.TENANT, JSON.parse(await request.text()));
  } catch {
    // not JSON
  }
  if (beacon && env.VIDEO_STATS) await countEvent(env.VIDEO_STATS, beacon.key, beacon.event);
  return new Response(null, { status: 204 });
};
