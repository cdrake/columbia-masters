"""Visual fingerprint per uploaded gallery video, for picking a varied default set.

Reads the club's R2 photo index, grabs three tiny frames per clip with ffmpeg (seeks are
HTTP range requests, so whole clips aren't downloaded) and reduces them to a few PCA
dimensions. Output: public/data/video-looks.json, {bucket key: [floats]}. The photo admin
combines these with play/finish counts to order each event's videos.
"""

import json
import logging
import subprocess
from pathlib import Path

import numpy as np
import requests

from .tenants import Tenant

GRID_W, GRID_H = 8, 6
FRAME_POINTS = (0.2, 0.5, 0.8)
DIMS = 8
# R2's public domain rejects the default python-requests agent.
HEADERS = {"User-Agent": "Mozilla/5.0 (club-site video-looks)"}


def _duration(url: str) -> float:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", url],
        capture_output=True,
        text=True,
        check=True,
    )
    return float(out.stdout.strip())


def _frame(url: str, at: float) -> np.ndarray:
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-ss", f"{at:.2f}", "-i", url, "-frames:v", "1"]
        + ["-vf", f"scale={GRID_W}:{GRID_H}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        capture_output=True,
        check=True,
    ).stdout
    return np.frombuffer(raw[: GRID_W * GRID_H * 3], dtype=np.uint8) / 255.0


def clip_vector(url: str) -> np.ndarray:
    length = _duration(url)
    return np.concatenate([_frame(url, length * p) for p in FRAME_POINTS])


def reduce(vectors: np.ndarray) -> np.ndarray:
    """PCA to DIMS, scaled so the farthest pair of clips is distance 1."""
    centered = vectors - vectors.mean(axis=0)
    u, s, _ = np.linalg.svd(centered, full_matrices=False)
    points = u[:, :DIMS] * s[:DIMS]
    far = max(np.linalg.norm(points[:, None] - points[None], axis=-1).max(), 1e-9)
    return points / far


def write_video_looks(tenant: Tenant) -> Path | None:
    base = tenant.raw.get("photos", {}).get("baseUrl")
    if not base:
        logging.error(f"{tenant.slug}: no photos.baseUrl in tenant.json")
        return None
    res = requests.get(f"{base}{tenant.slug}/index.json", headers=HEADERS, timeout=30)
    res.raise_for_status()
    keys = [v["key"] for e in res.json()["events"] for v in e.get("videos", [])]
    if len(keys) < 2:
        logging.info(f"{tenant.slug}: fewer than 2 videos, nothing to compare")
        return None
    vectors = []
    for i, key in enumerate(keys, 1):
        logging.info(f"[{i}/{len(keys)}] {key}")
        vectors.append(clip_vector(base + key))
    looks = reduce(np.array(vectors))
    out = tenant.web_data_dir / "video-looks.json"
    payload = {k: [round(float(x), 3) for x in row] for k, row in zip(keys, looks)}
    out.write_text(json.dumps(payload, separators=(",", ":")) + "\n", encoding="utf-8")
    logging.info(f"Wrote {out} ({len(keys)} videos)")
    return out
