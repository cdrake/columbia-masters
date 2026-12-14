import type { VideoStats } from "./video-stats";

/** Bucket key → visual fingerprint from `hatch run video-looks` (farthest pair ≈ 1 apart). */
export type VideoLooks = Record<string, number[]>;

/**
 * Plays with a bonus for watching to the end, smoothed so unwatched clips start at 0.5.
 * shortcut: hidden clips rarely get played, so the first set tends to keep its places;
 * add exploration (e.g. rotate one slot) if officers want hidden clips to get a chance.
 */
export const appeal = (s?: { plays: number; completions: number }) =>
  s ? (s.plays + 2 * s.completions + 1) / (s.plays + 2) : 0.5;

const distance = (a?: number[], b?: number[]) =>
  a && b ? Math.hypot(...a.map((x, i) => x - b[i])) : 1;

/**
 * Greedy order: each next clip maximises appeal (scaled 0..1) plus its distance to the
 * closest clip already picked, so the first few cover the widest range of what was filmed
 * and lean towards the ones people click and finish. With no stats it is a pure spread.
 */
export function rankVideos(keys: string[], looks: VideoLooks, stats: VideoStats): string[] {
  const best = Math.max(...keys.map((k) => appeal(stats[k])));
  const left = [...keys];
  const picked: string[] = [];
  const gap = new Map(keys.map((k) => [k, 1]));
  while (left.length) {
    let i = 0;
    let top = -Infinity;
    left.forEach((k, j) => {
      const score = appeal(stats[k]) / best + (picked.length ? gap.get(k)! : 0);
      if (score > top) [i, top] = [j, score];
    });
    const [k] = left.splice(i, 1);
    picked.push(k);
    for (const o of left) gap.set(o, Math.min(gap.get(o)!, distance(looks[k], looks[o])));
  }
  return picked;
}
