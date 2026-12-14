// Member photo uploads: contract + logic shared by the upload page
// (src/admin/photos.ts), the Pages Function (functions/api/admin/photos.ts),
// the Vite dev API (build/admin-dev-api.ts) and the gallery (src/main.ts).
//
// Photos live in an R2 bucket under <tenant>/<event>/<id>.jpg (+ -thumb.jpg).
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

export interface PhotoEvent {
  slug: string;
  name: string;
  /** ISO date or "". */
  date: string;
  type: "meet" | "social";
  /** "scy" | "scm" | "lcm" | "" */
  course: string;
  photos: PhotoEntry[];
}

/** <tenant>/index.json in the bucket. */
export interface PhotoIndex {
  version: 1;
  totalBytes: number;
  events: PhotoEvent[];
}

export type PhotoEventInput = Omit<PhotoEvent, "photos">;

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
  putJpeg(key: string, bytes: Uint8Array): Promise<void>;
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
  const others = await otherTenantsBytes(store, tenant);
  const ok = (index: PhotoIndex): Result => ({
    status: 200,
    body: { index, usedBytes: others + index.totalBytes, quotaBytes },
  });

  if (req.action === "list") return ok((await store.readIndex(ik)).index);

  if (req.action === "delete") {
    if (typeof req.key !== "string") return fail(400, "Missing photo key.");
    let removed: PhotoEntry | undefined;
    const result = await updateIndex(store, ik, (index) => {
      removed = undefined;
      for (const evt of index.events) {
        const i = evt.photos.findIndex((p) => p.key === req.key);
        if (i >= 0) [removed] = evt.photos.splice(i, 1);
      }
      if (!removed) return fail(404, "That photo is already gone.");
      index.events = index.events.filter((e) => e.photos.length);
      index.totalBytes = Math.max(0, index.totalBytes - removed.bytes);
      return index;
    });
    if ("status" in result) return result;
    // Index first, files second: a failed delete leaves an orphan file, never a broken image.
    await store.remove([removed!.key, removed!.thumb]);
    return ok(result);
  }

  if (req.action !== "upload") return fail(400, "Unknown action.");

  const errs = validateEvent(req.event);
  if (req.caption !== undefined && (typeof req.caption !== "string" || req.caption.length > 200)) {
    errs.push("caption must be at most 200 characters");
  }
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
  const bytes = photo.length + thumb.length;

  // Quota check before writing anything. updateIndex re-checks against the latest index.
  const { index: current } = await store.readIndex(ik);
  if (others + current.totalBytes + bytes > quotaBytes) {
    return fail(507, "Photo storage is full. Ask the web admin to free up space.");
  }

  const slug = req.event.slug;
  const id = newId();
  const entry: PhotoEntry = {
    key: `${tenant}/${slug}/${id}.jpg`,
    thumb: `${tenant}/${slug}/${id}-thumb.jpg`,
    caption: (req.caption ?? "").trim(),
    bytes,
    uploadedAt: now.toISOString(),
  };
  await store.putJpeg(entry.key, photo);
  await store.putJpeg(entry.thumb, thumb);

  const result = await updateIndex(store, ik, (index) => {
    if (others + index.totalBytes + bytes > quotaBytes) {
      return fail(507, "Photo storage is full. Ask the web admin to free up space.");
    }
    let evt = index.events.find((e) => e.slug === slug);
    if (!evt) {
      const { slug: s, name, date, type, course } = req.event;
      evt = { slug: s, name: name.trim(), date, type, course, photos: [] };
      index.events.push(evt);
    }
    evt.photos.push(entry);
    index.totalBytes += bytes;
    return index;
  });
  if ("status" in result) {
    await store.remove([entry.key, entry.thumb]);
    return result;
  }
  return ok(result);
}
