// /admin/photos/ — upload meet and practice photos and videos to the gallery.
// Photos are resized and re-encoded here (which also strips EXIF/GPS); videos
// must already be small MP4 proxies (README) and get a poster frame grabbed
// here. Both go to /api/admin/photos, which stores them in R2 (shared/photos.ts).

import "../style.css";
import "./admin.css";
import "./photos.css";
import {
  MAX_PHOTO_EDGE,
  MAX_VIDEO_BYTES,
  photoSlug,
  POSTER_EDGE,
  THUMB_EDGE,
  type PhotoEventInput,
  type PhotoIndex,
  type PhotoResponse,
} from "../../shared/photos";
import type { GalleryEvent } from "../types";
import type { VideoStats } from "../../shared/video-stats";
import { rankVideos, type VideoLooks } from "../../shared/video-rank";
import { ApiFailure, photos as api, uploadVideo, videoStats } from "./api";
import tenant from "virtual:tenant";
import { field, h } from "./dom";

const NEW_EVENT = "__new__";

function courseSelect() {
  return h(
    "select",
    {},
    h("option", { value: "" }, "—"),
    h("option", { value: "scy" }, "SCY"),
    h("option", { value: "scm" }, "SCM"),
    h("option", { value: "lcm" }, "LCM")
  );
}

let state: PhotoResponse;
/** Events from the static gallery (public/gallery/index.json), so uploads can join them. */
let staticEvents: PhotoEventInput[] = [];
/** Gallery play counts; empty when the VIDEO_STATS database isn't set up. */
let stats: VideoStats = {};

const ui = {
  meter: h("p", { class: "ph-meter" }),
  event: h("select", {}),
  newFields: h("div", { class: "ph-new", hidden: true }),
  name: h("input", { type: "text", maxlength: "100", placeholder: "e.g. 2026 SC SCY State Championship" }),
  date: h("input", { type: "date" }),
  type: h("select", {}, h("option", { value: "meet" }, "Meet"), h("option", { value: "social" }, "Social / practice")),
  course: courseSelect(),
  caption: h("input", { type: "text", maxlength: "200", placeholder: "Optional, applies to every file in this batch" }),
  files: h("input", { type: "file", accept: "image/*,video/mp4", multiple: true }),
  upload: h("button", { class: "adm-primary", type: "submit" }, "Upload"),
  progress: h("ul", { class: "ph-progress" }),
  existing: h("div", { class: "ph-grid" }),
  existingTitle: h("h2", { class: "adm-subhead" }),
  edit: h("form", { class: "ph-edit", hidden: true }),
  editName: h("input", { type: "text", maxlength: "100", required: true }),
  editDate: h("input", { type: "date" }),
  editType: h("select", {}, h("option", { value: "meet" }, "Meet"), h("option", { value: "social" }, "Social / practice")),
  editCourse: courseSelect(),
  editSave: h("button", { class: "adm-secondary", type: "submit" }, "Save event details"),
  rank: h("button", { class: "adm-secondary", type: "button" }, "Rank videos by variety and views"),
};

function fmtBytes(n: number): string {
  return n >= 1e9 ? `${(n / 1e9).toFixed(2)} GB` : `${(n / 1e6).toFixed(1)} MB`;
}

function allEvents(index: PhotoIndex): PhotoEventInput[] {
  const seen = new Map<string, PhotoEventInput>();
  for (const e of [...index.events, ...staticEvents]) {
    if (!seen.has(e.slug)) seen.set(e.slug, { slug: e.slug, name: e.name, date: e.date, type: e.type, course: e.course });
  }
  return [...seen.values()].sort((a, b) => (b.date || "0").localeCompare(a.date || "0"));
}

function render(select = ui.event.value) {
  const { index, usedBytes, quotaBytes } = state;
  ui.meter.textContent =
    usedBytes > index.totalBytes
      ? `${fmtBytes(usedBytes)} of ${fmtBytes(quotaBytes)} shared photo storage used (${fmtBytes(index.totalBytes)} by this club)`
      : `${fmtBytes(usedBytes)} of ${fmtBytes(quotaBytes)} photo storage used`;

  ui.event.replaceChildren(
    h("option", { value: NEW_EVENT }, "+ New event…"),
    ...allEvents(index).map((e) => h("option", { value: e.slug }, e.date ? `${e.name} (${e.date})` : e.name))
  );
  ui.event.value = [...ui.event.options].some((o) => o.value === select) ? select : NEW_EVENT;
  ui.newFields.hidden = ui.event.value !== NEW_EVENT;
  renderExisting();
}

function renderExisting() {
  const evt = state.index.events.find((e) => e.slug === ui.event.value);
  const items = [
    ...(evt?.photos ?? []).map((p) => ({ key: p.key, preview: p.thumb, caption: p.caption, views: "" })),
    ...(evt?.videos ?? []).map((v, i) => ({
      key: v.key,
      preview: v.poster,
      caption: v.caption ? `▶ ${v.caption}` : "▶ Video",
      views:
        (i < tenant.videosShown ? "Shown first · " : "") +
        (stats[v.key] ? `${stats[v.key].plays} plays · ${stats[v.key].completions} watched to the end` : "0 plays"),
    })),
  ];
  ui.existingTitle.textContent = evt ? `Uploaded to ${evt.name} (${items.length})` : "";
  // Only uploaded events are editable; static gallery events live in the repo.
  ui.edit.hidden = !evt;
  ui.rank.hidden = (evt?.videos?.length ?? 0) < 2;
  if (evt) {
    ui.editName.value = evt.name;
    ui.editDate.value = evt.date;
    ui.editType.value = evt.type;
    ui.editCourse.value = evt.course;
  }
  ui.existing.replaceChildren(
    ...items.map((p) => {
      const del = h("button", { class: "adm-secondary ph-del", type: "button" }, "Delete");
      del.addEventListener("click", async () => {
        // Two-step instead of confirm() so it works the same everywhere.
        if (del.dataset.armed !== "1") {
          del.dataset.armed = "1";
          del.textContent = "Confirm delete";
          del.classList.add("adm-danger");
          return;
        }
        del.disabled = true;
        try {
          state = await api({ action: "delete", key: p.key });
          render();
        } catch (e) {
          del.disabled = false;
          showError(e);
        }
      });
      return h(
        "figure",
        { class: "ph-item" },
        h("img", { src: photoUrl(p.preview), alt: p.caption || evt!.name, loading: "lazy" }),
        p.caption ? h("figcaption", {}, p.caption) : null,
        p.views ? h("p", { class: "ph-views" }, p.views) : null,
        del
      );
    })
  );
}

const photoUrl = (key: string) => tenant.photoBase + key;

async function encode(bitmap: ImageBitmap, maxEdge: number, quality: number): Promise<Blob> {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not process image"))), "image/jpeg", quality)
  );
}

function once(el: HTMLElement, event: string): Promise<void> {
  return new Promise((resolve, reject) => {
    el.addEventListener(event, () => resolve(), { once: true });
    el.addEventListener("error", () => reject(new Error("Could not read video")), { once: true });
  });
}

/** A JPEG of the frame ~1 s in (past GoPro's black first frame), for the gallery poster. */
async function posterFrame(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.preload = "auto";
  try {
    video.src = url;
    await once(video, "loadeddata");
    video.currentTime = Math.min(1, video.duration / 2);
    await once(video, "seeked");
    const bitmap = await createImageBitmap(video);
    const poster = await encode(bitmap, POSTER_EDGE, 0.8);
    bitmap.close();
    return poster;
  } finally {
    video.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

async function sendVideo(file: File, event: PhotoEventInput, row: HTMLElement): Promise<PhotoResponse> {
  if (file.type !== "video/mp4") throw new Error("videos must be MP4");
  if (file.size > MAX_VIDEO_BYTES) {
    throw new Error(`larger than ${MAX_VIDEO_BYTES / 1e6} MB; make a 720p proxy first (README "Gallery Video")`);
  }
  const poster = await posterFrame(file);
  row.textContent = `${file.name}: uploading…`;
  const form = new FormData();
  form.append("meta", JSON.stringify({ event, caption: ui.caption.value.trim() || undefined }));
  form.append("video", file);
  form.append("poster", poster, "poster.jpg");
  return uploadVideo(form);
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function selectedEvent(): PhotoEventInput | string {
  if (ui.event.value !== NEW_EVENT) {
    return allEvents(state.index).find((e) => e.slug === ui.event.value) ?? "Pick an event.";
  }
  const name = ui.name.value.trim();
  if (!name) return "Give the new event a name.";
  const slug = photoSlug(ui.date.value ? `${ui.date.value.slice(0, 4)} ${name.replace(/^\d{4}\s+/, "")}` : name);
  if (!slug) return "The event name needs some letters or numbers.";
  return {
    slug,
    name,
    date: ui.date.value,
    type: ui.type.value as "meet" | "social",
    course: ui.course.value,
  };
}

async function uploadAll(e: Event) {
  e.preventDefault();
  const event = selectedEvent();
  if (typeof event === "string") return showError(new Error(event));
  const files = [...(ui.files.files ?? [])];
  if (!files.length) return showError(new Error("Choose one or more photos or videos."));

  ui.upload.disabled = true;
  ui.progress.replaceChildren();
  for (const file of files) {
    const row = h("li", {}, `${file.name}: preparing…`);
    ui.progress.append(row);
    try {
      if (file.type.startsWith("video/")) {
        state = await sendVideo(file, event, row);
        row.textContent = `${file.name}: done`;
        row.className = "ph-ok";
        continue;
      }
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      const [photo, thumb] = await Promise.all([encode(bitmap, MAX_PHOTO_EDGE, 0.82), encode(bitmap, THUMB_EDGE, 0.75)]);
      bitmap.close();
      row.textContent = `${file.name}: uploading…`;
      state = await api({
        action: "upload",
        event,
        caption: ui.caption.value.trim() || undefined,
        photoBase64: await toBase64(photo),
        thumbBase64: await toBase64(thumb),
      });
      row.textContent = `${file.name}: done`;
      row.className = "ph-ok";
    } catch (err) {
      const reason = err instanceof ApiFailure ? err.message : file.type.startsWith("video/") ? String((err as Error).message) : "couldn't read this image";
      row.textContent = `${file.name}: ${reason}`;
      row.className = "ph-fail";
      if (err instanceof ApiFailure && (err.status === 401 || err.status === 507 || err.status === 503)) break;
    }
  }
  ui.files.value = "";
  ui.upload.disabled = false;
  render(event.slug);
}

async function saveEvent(e: Event) {
  e.preventDefault();
  const slug = ui.event.value;
  ui.editSave.disabled = true;
  try {
    state = await api({
      action: "event",
      event: {
        slug,
        name: ui.editName.value.trim(),
        date: ui.editDate.value,
        type: ui.editType.value as "meet" | "social",
        course: ui.editCourse.value,
      },
    });
    render(slug);
    ui.progress.replaceChildren(h("li", { class: "ph-ok" }, "Event details saved."));
  } catch (err) {
    showError(err);
  } finally {
    ui.editSave.disabled = false;
  }
}

async function rankEventVideos() {
  const slug = ui.event.value;
  const evt = state.index.events.find((e) => e.slug === slug);
  if (!evt?.videos) return;
  ui.rank.disabled = true;
  try {
    // Written by `hatch run video-looks`; clips without a fingerprint count as new and different.
    const looks: VideoLooks = await fetch("/data/video-looks.json", { cache: "no-cache" })
      .then((r) => (r.ok ? r.json() : {}))
      .catch(() => ({}));
    const keys = rankVideos(evt.videos.map((v) => v.key), looks, stats);
    state = await api({ action: "order", slug, keys });
    render(slug);
    ui.progress.replaceChildren(
      h("li", { class: "ph-ok" }, `Videos reordered. The gallery shows the first ${tenant.videosShown}.`)
    );
  } catch (err) {
    showError(err);
  } finally {
    ui.rank.disabled = false;
  }
}

function showError(e: unknown) {
  ui.progress.replaceChildren(h("li", { class: "ph-fail" }, e instanceof Error ? e.message : String(e)));
}

async function main() {
  const app = document.getElementById("app")!;
  try {
    const [res, plays, gallery] = await Promise.all([
      api({ action: "list" }),
      videoStats().catch((): VideoStats => ({})),
      fetch("/gallery/index.json")
        .then((r) => (r.ok ? r.json() : { events: [] }))
        .catch(() => ({ events: [] })),
    ]);
    state = res;
    stats = plays;
    staticEvents = (gallery.events ?? []) as GalleryEvent[];
  } catch (e) {
    app.replaceChildren(
      h("p", { class: "adm-fatal" }, e instanceof ApiFailure ? e.message : `Couldn't load photo uploads: ${e}`)
    );
    return;
  }

  ui.event.addEventListener("change", () => {
    ui.newFields.hidden = ui.event.value !== NEW_EVENT;
    renderExisting();
  });
  ui.newFields.append(
    field("Event name", ui.name),
    h("div", { class: "ph-row" }, field("Date", ui.date), field("Type", ui.type), field("Course", ui.course))
  );
  ui.edit.addEventListener("submit", saveEvent);
  ui.edit.append(
    field("Event name", ui.editName),
    h("div", { class: "ph-row" }, field("Date", ui.editDate), field("Type", ui.editType), field("Course", ui.editCourse)),
    h("div", { class: "adm-actions" }, ui.editSave, ui.rank)
  );
  ui.rank.addEventListener("click", rankEventVideos);

  app.replaceChildren(
    h(
      "header",
      { class: "adm-top" },
      h("div", { class: "adm-brand" }, "Photo Uploads"),
      h("a", { class: "adm-top-link", href: "/admin/" }, "Site editor"),
      h("a", { class: "adm-top-link", href: "/#gallery", target: "_blank", rel: "noopener" }, "View gallery ↗")
    ),
    h(
      "main",
      { class: "ph-main" },
      h(
        "form",
        { class: "ph-card", onsubmit: uploadAll },
        h("h1", {}, "Add photos and videos to the gallery"),
        ui.meter,
        field("Event", ui.event),
        ui.newFields,
        field("Caption", ui.caption),
        field(
          "Photos or videos",
          ui.files,
          `Photos are resized to ${MAX_PHOTO_EDGE}px and location data is removed before upload. Videos must be MP4s under ${MAX_VIDEO_BYTES / 1e6} MB.`
        ),
        h("div", { class: "adm-actions" }, ui.upload),
        ui.progress
      ),
      h("section", { class: "ph-card" }, ui.existingTitle, ui.edit, ui.existing)
    )
  );
  render();
}

main();
