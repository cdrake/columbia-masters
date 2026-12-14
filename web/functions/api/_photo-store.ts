// R2-backed PhotoStore, shared by the admin photo Function and the weekly video ranking.
// Files starting with "_" are not routes.

import { emptyIndex, type PhotoIndex, type PhotoStore } from "../../shared/photos";
import type { R2Bucket } from "./admin/_lib";

export function r2Store(bucket: R2Bucket): PhotoStore {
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
