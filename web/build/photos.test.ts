import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyIndex, handlePhotoRequest, handleVideoUpload, reorderVideos, type PhotoIndex, type PhotoStore } from "../shared/photos.ts";

function memoryStore() {
  const files = new Map<string, Uint8Array | string>();
  const store: PhotoStore = {
    async readIndex(key) {
      const text = files.get(key) as string | undefined;
      return text ? { index: JSON.parse(text) as PhotoIndex, version: text } : { index: emptyIndex(), version: null };
    },
    async writeIndex(key, index, version) {
      if ((files.get(key) ?? null) !== version) return false;
      files.set(key, JSON.stringify(index));
      return true;
    },
    async putFile(key, bytes) {
      files.set(key, bytes);
    },
    async remove(keys) {
      for (const k of keys) files.delete(k);
    },
    async tenants() {
      return [...new Set([...files.keys()].map((k) => k.split("/")[0]))];
    },
  };
  return { store, files };
}

const event = { slug: "2026-cola-classic", name: "2026 Cola Classic", date: "2026-12-12", type: "meet", course: "scy" };
const mp4 = new Uint8Array([0, 0, 0, 0x20, ...new TextEncoder().encode("ftypisom"), ...new Uint8Array(100)]);
const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Uint8Array(50)]);

function videoForm(video: Uint8Array) {
  const form = new FormData();
  form.append("meta", JSON.stringify({ event, caption: "50 free" }));
  form.append("video", new Blob([video], { type: "video/mp4" }), "clip.mp4");
  form.append("poster", new Blob([jpeg], { type: "image/jpeg" }), "poster.jpg");
  return form;
}

test("video upload stores the clip and poster, and delete removes both", async () => {
  const { store, files } = memoryStore();
  const up = await handleVideoUpload(store, "colm", videoForm(mp4), 1e9);
  assert.equal(up.status, 200);
  const { index } = up.body as { index: PhotoIndex };
  const [video] = index.events[0].videos!;
  assert.match(video.key, /^colm\/2026-cola-classic\/.+\.mp4$/);
  assert.equal(video.caption, "50 free");
  assert.equal(index.totalBytes, mp4.length + jpeg.length);
  assert.ok(files.has(video.key) && files.has(video.poster));

  const del = await handlePhotoRequest(store, "colm", { action: "delete", key: video.key }, 1e9);
  assert.equal(del.status, 200);
  assert.deepEqual((del.body as { index: PhotoIndex }).index, { version: 1, totalBytes: 0, events: [] });
  assert.ok(!files.has(video.key) && !files.has(video.poster));
});

test("video upload rejects non-MP4 files and respects the quota", async () => {
  const { store, files } = memoryStore();
  assert.equal((await handleVideoUpload(store, "colm", videoForm(jpeg), 1e9)).status, 400);
  assert.equal((await handleVideoUpload(store, "colm", videoForm(mp4), 10)).status, 507);
  assert.equal(files.size, 0);
});

test("editing an event changes its details and keeps its uploads", async () => {
  const { store } = memoryStore();
  await handleVideoUpload(store, "colm", videoForm(mp4), 1e9);
  const edit = { ...event, name: " Cola Classic ", course: "scm" };
  const res = await handlePhotoRequest(store, "colm", { action: "event", event: edit }, 1e9);
  const [evt] = (res.body as { index: PhotoIndex }).index.events;
  assert.equal(evt.name, "Cola Classic");
  assert.equal(evt.course, "scm");
  assert.equal(evt.videos!.length, 1);
  const missing = { ...edit, slug: "nope" };
  assert.equal((await handlePhotoRequest(store, "colm", { action: "event", event: missing }, 1e9)).status, 404);
});

test("reordering videos keeps every clip and refuses a stale list", async () => {
  const { store } = memoryStore();
  await handleVideoUpload(store, "colm", videoForm(mp4), 1e9);
  await handleVideoUpload(store, "colm", videoForm(mp4), 1e9);
  const order = (res: { body: unknown }) => (res.body as { index: PhotoIndex }).index.events[0].videos!.map((v) => v.key);
  const [a, b] = order(await handlePhotoRequest(store, "colm", { action: "list" }, 1e9));
  const res = await handlePhotoRequest(store, "colm", { action: "order", slug: event.slug, keys: [b, a] }, 1e9);
  assert.deepEqual(order(res), [b, a]);
  const stale = await handlePhotoRequest(store, "colm", { action: "order", slug: event.slug, keys: [b, b] }, 1e9);
  assert.equal(stale.status, 409);
  const weekly = (await reorderVideos(store, "colm", (keys) => [...keys].reverse())) as PhotoIndex;
  assert.deepEqual(weekly.events[0].videos!.map((v) => v.key), [a, b]);
});
