// POST /api/admin/photos — upload, delete or list member photos in the R2
// bucket bound as PHOTOS. Behind the same Access check as the editor
// (_middleware.ts). Logic lives in shared/photos.ts; this file maps it onto R2.
// The public gallery reads <tenant>/index.json from the bucket's public URL,
// never through a Function.

import { DEFAULT_QUOTA_BYTES, emptyIndex, handlePhotoRequest, handleVideoUpload, type PhotoIndex, type PhotoStore } from "../../../shared/photos";
import { fail, json, type AdminFunction, type R2Bucket } from "./_lib";

function r2Store(bucket: R2Bucket): PhotoStore {
  return {
    async readIndex(key) {
      const obj = await bucket.get(key);
      if (!obj) return { index: emptyIndex(), version: null };
      return { index: JSON.parse(await obj.text()) as PhotoIndex, version: obj.etag };
    },
    async writeIndex(key, index, version) {
      // Conditional put: null means another upload changed the index first.
      // (The very first write is unconditional; a race there only loses one entry.)
      const res = await bucket.put(key, JSON.stringify(index), {
        httpMetadata: { contentType: "application/json", cacheControl: "no-cache" },
        ...(version ? { onlyIf: { etagMatches: version } } : {}),
      });
      return res !== null;
    },
    async putFile(key, bytes, contentType) {
      // Keys are unique per upload, so browsers and the CDN can cache them forever.
      await bucket.put(key, bytes, {
        httpMetadata: { contentType, cacheControl: "public, max-age=31536000, immutable" },
      });
    },
    async remove(keys) {
      await bucket.delete(keys);
    },
    async tenants() {
      // One list call per request (a Class A op; 1M/month free).
      const res = await bucket.list({ delimiter: "/" });
      return res.delimitedPrefixes.map((p) => p.replace(/\/$/, ""));
    },
  };
}

export const onRequestPost: AdminFunction = async ({ request, env }) => {
  if (!env.PHOTOS) return fail(503, "Photo uploads aren't set up on this deployment yet (no PHOTOS bucket).");
  const quota = Number(env.PHOTOS_QUOTA_BYTES) || DEFAULT_QUOTA_BYTES;

  const store = r2Store(env.PHOTOS);
  if (request.headers.get("Content-Type")?.startsWith("multipart/form-data")) {
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      return fail(400, "Expected a multipart video upload.");
    }
    const { status, body: out } = await handleVideoUpload(store, env.TENANT, form, quota);
    return json(status, out);
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail(400, "Expected a JSON body.");
  }
  const { status, body: out } = await handlePhotoRequest(store, env.TENANT, body, quota);
  return json(status, out);
};
