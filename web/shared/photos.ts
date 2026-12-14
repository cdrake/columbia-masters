// Member photo and video uploads: contract + logic shared by the upload page
// (src/admin/photos.ts), the Pages Function (functions/api/admin/photos.ts),
// the Vite dev API (build/admin-dev-api.ts) and the gallery (src/main.ts).
//
// Photos live in an R2 bucket under <tenant>/<event>/<id>.jpg (+ -thumb.jpg),
// videos under <id>.mp4 (+ -poster.jpg).
// <tenant>/index.json lists them; the site reads it straight from the bucket's
// public URL, so viewing the gallery never runs a Function. Only uploads and
// deletes do.

import type { ApiError } from "./publish";

export interface PhotoEntry {
  /** Bucket key of the full-size JPEG, relative to the public base URL. */
  key: string;
  /** Bucket key of the thumbnail JPEG. */
  thumb: string;
  caption: string;
  /** Full + thumbnail size, counted against the storage quota. */
  bytes: number;
  uploadedAt: string;
}

export interface VideoEntry {
  /** Bucket key of the MP4. */
  key: string;
  /** Bucket key of the JPEG poster frame. */
  poster: string;
  caption: string;
  /** Video + poster size, counted against the storage quota. */
  bytes: number;
  uploadedAt: string;
}

export interface PhotoEvent {
  slug: string;
  name: string;
  /** ISO date or "". */
  date: string;
  type: "meet" | "social";
  /** "scy" | "scm" | "lcm" | "" */
  course: string;
  photos: PhotoEntry[];
  /** Absent in indexes written before video support. */
  videos?: VideoEntry[];
}

/** <tenant>/index.json in the bucket. */
export interface PhotoIndex {
  version: 1;
  totalBytes: number;
  events: PhotoEvent[];
}

export type PhotoEventInput = Omit<PhotoEvent, "photos" | "videos">;

/** The "meta" part of a multipart video upload (see handleVideoUpload). */
export interface VideoMeta {
  event: PhotoEventInput;
  caption?: string;
}

/** POST /api/admin/photos */
export type PhotoRequest =
  | {
      action: "upload";
      /** Used only when the event isn't in the index yet; an existing event keeps its details. */
      event: PhotoEventInput;
      caption?: string;
      photoBase64: string;
      thumbBase64: string;
    }
  | { action: "delete"; key: string }
  /** Change an uploaded event's name, date, type or course. The slug (its R2 folder) stays. */
  | { action: "event"; event: PhotoEventInput }
  /** New display order of one event's videos: every key exactly once. */
  | { action: "order"; slug: string; keys: string[] }
  | { action: "list" };

export interface PhotoResponse {
  index: PhotoIndex;
  /** Bytes used by every club sharing the bucket (the quota is bucket-wide). */
  usedBytes: number;
  quotaBytes: number;
}

// The client resizes to MAX_PHOTO_EDGE px JPEG (~300-600 KB), so these caps only stop abuse.
export const MAX_PHOTO_EDGE = 2048;
export const THUMB_EDGE = 480;
export const MAX_PHOTO_BYTES = 2_000_000;
export const MAX_THUMB_BYTES = 250_000;
export const POSTER_EDGE = 960;
// Proxies from the README ffmpeg recipe (720p, 20 s segments, <=3 Mbit/s) are ~8 MB.
export const MAX_VIDEO_BYTES = 10_000_000;
/**
 * R2's free tier is 10 GB-month for the whole account, so this cap covers every
 * club sharing the bucket, not each one. Override with PHOTOS_QUOTA_BYTES.
 */
export const DEFAULT_QUOTA_BYTES = 8_000_000_000;

export const PHOTO_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const COURSES = new Set(["", "scy", "scm", "lcm"]);

export const indexKey = (tenant: string) => `${tenant}/index.json`;

export const emptyIndex = (): PhotoIndex => ({ version: 1, totalBytes: 0, events: [] });

export function photoSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/, "");
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
// ISO base media files start with a box whose type (bytes 4-7) is "ftyp".
const isMp4 = (b: Uint8Array) => b.length > 8 && String.fromCharCode(b[4], b[5], b[6], b[7]) === "ftyp";

function validateEvent(e: PhotoEventInput | undefined): string[] {
  if (!e || typeof e !== "object") return ["missing event"];
  const errs: string[] = [];
  if (typeof e.slug !== "string" || !PHOTO_SLUG_RE.test(e.slug) || e.slug.length > 80) errs.push("invalid event slug");
  if (typeof e.name !== "string" || !e.name.trim() || e.name.length > 100) errs.push("event name is required (max 100 characters)");
  if (typeof e.date !== "string" || (e.date !== "" && !DATE_RE.test(e.date))) errs.push("event date must be YYYY-MM-DD or blank");
  if (e.type !== "meet" && e.type !== "social") errs.push('event type must be "meet" or "social"');
  if (typeof e.course !== "string" || !COURSES.has(e.course)) errs.push("invalid course");
  return errs;
}

/** Storage the handler needs: R2 in production, a folder on disk in dev. */
export interface PhotoStore {
  /** The index and an opaque version (null when it doesn't exist yet). */
  readIndex(key: string): Promise<{ index: PhotoIndex; version: string | null }>;
  /** Write the index only if it is still at `version`; false = someone else wrote first. */
  writeIndex(key: string, index: PhotoIndex, version: string | null): Promise<boolean>;
  /** Store an immutable media file (keys are unique per upload). */
  putFile(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  remove(keys: string[]): Promise<void>;
  /** Top-level folders in the bucket, i.e. every club that has uploaded photos. */
  tenants(): Promise<string[]>;
}

type Result = { status: number; body: PhotoResponse | ApiError };

/** Bytes stored by the other clubs in the bucket (their index totals). */
async function otherTenantsBytes(store: PhotoStore, tenant: string): Promise<number> {
  const others = (await store.tenants()).filter((t) => t !== tenant);
  const totals = await Promise.all(others.map(async (t) => (await store.readIndex(indexKey(t))).index.totalBytes));
  return totals.reduce((a, b) => a + b, 0);
}

const fail = (status: number, error: string, details?: string[]): Result => ({
  status,
  body: { error, ...(details ? { details } : {}) },
});

const okResult = (index: PhotoIndex, others: number, quotaBytes: number): Result => ({
  status: 200,
  body: { index, usedBytes: others + index.totalBytes, quotaBytes },
});

const STORAGE_FULL = "Photo storage is full. Ask the web admin to free up space.";

function newId(): string {
  const rand = crypto.getRandomValues(new Uint8Array(6));
  return `${Date.now().toString(36)}-${[...rand].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Re-read, change and conditionally write the index; retries when uploads race. */
async function updateIndex(
  store: PhotoStore,
  key: string,
  change: (index: PhotoIndex) => PhotoIndex | Result
): Promise<PhotoIndex | Result> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const { index, version } = await store.readIndex(key);
    const next = change(structuredClone(index));
    if ("status" in next) return next;
    if (await store.writeIndex(key, next, version)) return next;
  }
  return fail(409, "Lots of uploads at once. Try that photo again.");
}

/** Reorder every event's videos in place (weekly ranking); the set of clips never changes. */
export async function reorderVideos(store: PhotoStore, tenant: string, order: (keys: string[]) => string[]) {
  return updateIndex(store, indexKey(tenant), (index) => {
    for (const evt of index.events) {
      if (!evt.videos || evt.videos.length < 2) continue;
      const byKey = new Map(evt.videos.map((v) => [v.key, v]));
      evt.videos = order([...byKey.keys()]).map((k) => byKey.get(k)!);
    }
    return index;
  });
}

function validateMeta(event: PhotoEventInput | undefined, caption: unknown): string[] {
  const errs = validateEvent(event);
  if (caption !== undefined && (typeof caption !== "string" || caption.length > 200)) {
    errs.push("caption must be at most 200 characters");
  }
  return errs;
}

type Media = { kind: "photos" | "videos"; main: Uint8Array; preview: Uint8Array };

/** Store a photo (+ thumbnail) or video (+ poster) and add it to the event, within the quota. */
async function addMedia(
  store: PhotoStore,
  tenant: string,
  quotaBytes: number,
  now: Date,
  event: PhotoEventInput,
  caption: string | undefined,
  media: Media
): Promise<Result> {
  const ik = indexKey(tenant);
  const others = await otherTenantsBytes(store, tenant);
  const bytes = media.main.length + media.preview.length;

  // Quota check before writing anything. updateIndex re-checks against the latest index.
  const { index: current } = await store.readIndex(ik);
  if (others + current.totalBytes + bytes > quotaBytes) return fail(507, STORAGE_FULL);

  const base = `${tenant}/${event.slug}/${newId()}`;
  const isVideo = media.kind === "videos";
  const key = isVideo ? `${base}.mp4` : `${base}.jpg`;
  const preview = isVideo ? `${base}-poster.jpg` : `${base}-thumb.jpg`;
  const common = { key, caption: (caption ?? "").trim(), bytes, uploadedAt: now.toISOString() };
  await store.putFile(key, media.main, isVideo ? "video/mp4" : "image/jpeg");
  await store.putFile(preview, media.preview, "image/jpeg");

  const result = await updateIndex(store, ik, (index) => {
    if (others + index.totalBytes + bytes > quotaBytes) return fail(507, STORAGE_FULL);
    let evt = index.events.find((e) => e.slug === event.slug);
    if (!evt) {
      const { slug, name, date, type, course } = event;
      evt = { slug, name: name.trim(), date, type, course, photos: [] };
      index.events.push(evt);
    }
    if (isVideo) (evt.videos ??= []).push({ ...common, poster: preview });
    else evt.photos.push({ ...common, thumb: preview });
    index.totalBytes += bytes;
    return index;
  });
  if ("status" in result) {
    await store.remove([key, preview]);
    return result;
  }
  return okResult(result, others, quotaBytes);
}

export async function handlePhotoRequest(
  store: PhotoStore,
  tenant: string,
  body: unknown,
  quotaBytes: number,
  now = new Date()
): Promise<Result> {
  const req = body as PhotoRequest;
  if (!req || typeof req !== "object") return fail(400, "Expected a JSON body.");
  const ik = indexKey(tenant);

  if (req.action === "list") {
    return okResult((await store.readIndex(ik)).index, await otherTenantsBytes(store, tenant), quotaBytes);
  }

  if (req.action === "delete") {
    if (typeof req.key !== "string") return fail(400, "Missing photo key.");
    let removed: string[] = [];
    const result = await updateIndex(store, ik, (index) => {
      removed = [];
      let bytes = 0;
      for (const evt of index.events) {
        const p = evt.photos.findIndex((x) => x.key === req.key);
        if (p >= 0) {
          const [gone] = evt.photos.splice(p, 1);
          removed = [gone.key, gone.thumb];
          bytes = gone.bytes;
        }
        const v = evt.videos?.findIndex((x) => x.key === req.key) ?? -1;
        if (v >= 0) {
          const [gone] = evt.videos!.splice(v, 1);
          removed = [gone.key, gone.poster];
          bytes = gone.bytes;
        }
      }
      if (!removed.length) return fail(404, "That file is already gone.");
      index.events = index.events.filter((e) => e.photos.length || e.videos?.length);
      index.totalBytes = Math.max(0, index.totalBytes - bytes);
      return index;
    });
    if ("status" in result) return result;
    // Index first, files second: a failed delete leaves an orphan file, never a broken image.
    await store.remove(removed);
    return okResult(result, await otherTenantsBytes(store, tenant), quotaBytes);
  }

  if (req.action === "event") {
    const errs = validateEvent(req.event);
    if (errs.length) return fail(400, "Invalid event.", errs);
    const { slug, name, date, type, course } = req.event;
    const result = await updateIndex(store, ik, (index) => {
      const evt = index.events.find((e) => e.slug === slug);
      if (!evt) return fail(404, "That event has no uploads.");
      Object.assign(evt, { name: name.trim(), date, type, course });
      return index;
    });
    if ("status" in result) return result;
    return okResult(result, await otherTenantsBytes(store, tenant), quotaBytes);
  }

  if (req.action === "order") {
    const { slug, keys } = req;
    const result = await updateIndex(store, ik, (index) => {
      const evt = index.events.find((e) => e.slug === slug);
      if (!evt) return fail(404, "That event has no uploads.");
      const byKey = new Map((evt.videos ?? []).map((v) => [v.key, v]));
      if (!Array.isArray(keys) || keys.length !== byKey.size || new Set(keys).size !== keys.length || !keys.every((k) => byKey.has(k))) {
        return fail(409, "The videos changed since the page loaded. Reload and try again.");
      }
      evt.videos = keys.map((k) => byKey.get(k)!);
      return index;
    });
    if ("status" in result) return result;
    return okResult(result, await otherTenantsBytes(store, tenant), quotaBytes);
  }

  if (req.action !== "upload") return fail(400, "Unknown action.");

  const errs = validateMeta(req.event, req.caption);
  if (typeof req.photoBase64 !== "string" || typeof req.thumbBase64 !== "string") errs.push("missing image data");
  if (errs.length) return fail(400, "Invalid upload.", errs);

  let photo: Uint8Array, thumb: Uint8Array;
  try {
    photo = base64ToBytes(req.photoBase64);
    thumb = base64ToBytes(req.thumbBase64);
  } catch {
    return fail(400, "Image data isn't valid base64.");
  }
  if (!isJpeg(photo) || !isJpeg(thumb)) return fail(400, "Photos must be JPEGs (the upload page converts them).");
  if (photo.length > MAX_PHOTO_BYTES) return fail(413, `Photo is larger than ${MAX_PHOTO_BYTES / 1e6} MB.`);
  if (thumb.length > MAX_THUMB_BYTES) return fail(413, "Thumbnail is too large.");
  return addMedia(store, tenant, quotaBytes, now, req.event, req.caption, { kind: "photos", main: photo, preview: thumb });
}

/**
 * Multipart POST /api/admin/photos: "meta" (JSON VideoMeta), "video" (MP4) and
 * "poster" (JPEG). Raw bytes rather than base64 JSON keeps a 10 MB upload
 * within the Function's CPU budget.
 */
export async function handleVideoUpload(
  store: PhotoStore,
  tenant: string,
  form: FormData,
  quotaBytes: number,
  now = new Date()
): Promise<Result> {
  let meta: VideoMeta;
  try {
    meta = JSON.parse(String(form.get("meta")));
  } catch {
    return fail(400, "Missing upload details.");
  }
  const video = form.get("video");
  const poster = form.get("poster");
  const errs = validateMeta(meta?.event, meta?.caption);
  if (!(video instanceof Blob) || !(poster instanceof Blob)) errs.push("missing video or poster");
  if (errs.length) return fail(400, "Invalid upload.", errs);
  const videoBlob = video as Blob;
  const posterBlob = poster as Blob;
  if (videoBlob.size > MAX_VIDEO_BYTES) return fail(413, `Video is larger than ${MAX_VIDEO_BYTES / 1e6} MB.`);
  if (posterBlob.size > MAX_THUMB_BYTES) return fail(413, "Poster image is too large.");

  const main = new Uint8Array(await videoBlob.arrayBuffer());
  const preview = new Uint8Array(await posterBlob.arrayBuffer());
  if (!isMp4(main)) return fail(400, "Videos must be MP4 files.");
  if (!isJpeg(preview)) return fail(400, "Poster must be a JPEG.");
  return addMedia(store, tenant, quotaBytes, now, meta.event, meta.caption, { kind: "videos", main, preview });
}
