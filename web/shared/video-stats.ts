// Gallery video play/finish counts: the gallery beacons POST /api/video-stats
// (functions/api/video-stats.ts), admins read GET /api/admin/video-stats.

export type VideoStatEvent = "play" | "complete";

/** Counts per R2 video key. */
export type VideoStats = Record<string, { plays: number; completions: number }>;

const VIDEO_KEY_RE = /^[\w-]+\/[\w-]+\/[\w-]+\.mp4$/;

/** A beacon's video key and event, or null. Only this club's uploaded clips count. */
export function parseBeacon(tenant: string, body: unknown): { key: string; event: VideoStatEvent } | null {
  const b = body as { key?: unknown; event?: unknown } | null;
  if (!b || typeof b.key !== "string" || (b.event !== "play" && b.event !== "complete")) return null;
  if (!b.key.startsWith(`${tenant}/`) || !VIDEO_KEY_RE.test(b.key)) return null;
  return { key: b.key, event: b.event };
}
