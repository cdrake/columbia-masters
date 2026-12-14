// GET /api/admin/video-stats — play/finish counts for this club's videos (behind Access).

import { readStats } from "../_video-stats-db";
import { fail, json, type AdminFunction } from "./_lib";

export const onRequestGet: AdminFunction = async ({ env }) => {
  if (!env.VIDEO_STATS) return fail(503, "Video stats aren't set up on this deployment (no VIDEO_STATS database).");
  return json(200, await readStats(env.VIDEO_STATS, env.TENANT));
};
