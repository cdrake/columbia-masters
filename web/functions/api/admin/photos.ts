// POST /api/admin/photos — upload, delete or list member photos in the R2
// bucket bound as PHOTOS. Behind the same Access check as the editor
// (_middleware.ts). Logic lives in shared/photos.ts; this file maps it onto R2.
// The public gallery reads <tenant>/index.json from the bucket's public URL,
// never through a Function.

import { DEFAULT_QUOTA_BYTES, handlePhotoRequest, handleVideoUpload } from "../../../shared/photos";
import { r2Store } from "../_photo-store";
import { fail, json, type AdminFunction } from "./_lib";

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
