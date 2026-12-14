import { test } from "node:test";
import assert from "node:assert/strict";
import { parseBeacon } from "../shared/video-stats.ts";

test("beacons count only this club's uploaded videos", () => {
  const key = "colm/2026-drew-holiday-meet-and-social/mj4k2x-a1b2c3d4e5f6.mp4";
  assert.deepEqual(parseBeacon("colm", { key, event: "complete" }), { key, event: "complete" });
  assert.equal(parseBeacon("colm", { key: key.replace("colm", "other"), event: "play" }), null);
  assert.equal(parseBeacon("colm", { key: "colm/x/../../index.json", event: "play" }), null);
  assert.equal(parseBeacon("colm", { key, event: "pause" }), null);
});
