import { test } from "node:test";
import assert from "node:assert/strict";
import { rankVideos } from "../shared/video-rank.ts";

// Two near-identical clips from one swim (a1, a2) and two from another (b1, b2).
const looks = { a1: [0, 0], a2: [0.05, 0], b1: [1, 0], b2: [0.95, 0] };
const keys = ["a1", "a2", "b1", "b2"];

test("first picks span different swims, and finished clips move up", () => {
  const spread = rankVideos(keys, looks, {});
  assert.notEqual(spread[0][0], spread[1][0]);
  const watched = rankVideos(keys, looks, { a2: { plays: 4, completions: 4 }, b2: { plays: 3, completions: 0 } });
  assert.deepEqual(watched.slice(0, 2), ["a2", "b2"]);
});
