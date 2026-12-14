import type { VideoStatEvent } from "../shared/video-stats";
import { Marked } from "marked";
import type {
  TeamRecord,
  SiteEvent,
  ScheduleEntry,
  BoardMember,
  GalleryEvent,
  LocationEntry,
  FAQEntry,
} from "./types";
import tenant from "virtual:tenant";
import { indexKey, type PhotoIndex } from "../shared/photos";
import { fetchAllSheets } from "./sheets";
import { EVENT_STORE_BUTTON, TEAM_STORE_KEYWORD, teamStoreForm } from "../shared/team-store";
import { initThemePreview } from "./theme-preview";
import "./style.css";

const marked = new Marked();

/** Parse inline markdown to HTML. Links open in a new tab. */
function md(s: string): string {
  if (!s) return "";
  const html = marked.parseInline(s) as string;
  return html.replace(/<a /g, '<a target="_blank" rel="noopener" ');
}

let allRecords: TeamRecord[] = [];
/** Records `swimmerId` (else `swimmer`) → /swimmers/<slug>/ (data/swimmers.json; empty without swimmer pages). */
let swimmerSlugs: Record<string, string> = {};
const swimmerLink = (r: TeamRecord) => {
  const slug = swimmerSlugs[r.swimmerId || r.swimmer];
  return slug ? `<a href="/swimmers/${slug}/">${esc(r.swimmer)}</a>` : esc(r.swimmer);
};
let sortKey: keyof TeamRecord = "time";
let sortAsc = true;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
// Sections can be hidden or absent (admin layout, non-home pages): look up optionally.
const $opt = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel);

// --- Init ---

async function init() {
  const hasRecords = !!$opt("#results");
  // State-site club pages point the records section at that club's file.
  const recordsSrc = $opt("#records")?.dataset.src ?? `data/${tenant.teamCode}_all_records.json`;
  const [recordsRes, sheetData, slugs] = await Promise.all([
    hasRecords
      ? fetch(`${import.meta.env.BASE_URL}${recordsSrc}`).then((r) => r.json())
      : Promise.resolve([]),
    fetchAllSheets(),
    hasRecords && tenant.swimmerPages
      ? fetch(`${import.meta.env.BASE_URL}data/swimmers.json`).then((r) => (r.ok ? r.json() : {})).catch(() => ({})) // build-emitted; dev serves HTML here
      : Promise.resolve({}),
  ]);
  allRecords = recordsRes;
  swimmerSlugs = slugs;

  if (sheetData.events.length) renderEvents(sheetData.events);
  if (sheetData.schedule.length) renderSchedule(sheetData.schedule);
  await initGallery();
  await initLocationInfo(sheetData.schedule, sheetData.content);
  if (sheetData.board.length) renderBoard(sheetData.board);
  if (sheetData.faq.length) renderFAQ(sheetData.faq);
  if (Object.keys(sheetData.content).length) renderContent(sheetData.content);

  if (!hasRecords) return;
  populateFilters();
  restoreFilters();
  wireEvents();
  updateSortIndicators();
  render();
}

// --- Filters ---

function populateFilters() {
  const unique = (key: keyof TeamRecord) =>
    [...new Set(allRecords.map((r) => String(r[key] ?? "")))].filter(Boolean).sort();

  fillSelect("filter-course", unique("course"));
  fillSelect("filter-gender", unique("gender"));
  fillSelect("filter-event", getStrokes());
  fillSelect("filter-distance", getDistances());
  fillSelect("filter-year", unique("year").sort((a, b) => b.localeCompare(a)));
  fillSelect("filter-age", unique("ageGroup"));
  fillSelect("filter-team", unique("team"));
}

function fillSelect(id: string, values: string[]) {
  const sel = $opt<HTMLSelectElement>(`#${id}`);
  if (!sel) return;
  for (const v of values) {
    const opt = document.createElement("option");
    opt.value = v;
    opt.textContent = formatLabel(id, v);
    sel.appendChild(opt);
  }
}

function getStrokes(): string[] {
  const strokes = new Set<string>();
  for (const r of allRecords) {
    const stroke = extractStroke(r.event);
    if (stroke) strokes.add(stroke);
  }
  return [...strokes].sort();
}

function extractStroke(event: string): string {
  // Events like "50 Y Freestyle", "100 M Backstroke", "200 Y Individual Medley"
  const match = event.match(/\d+\s+[YM]\s+(.+)/i);
  return match ? match[1].trim() : event;
}

function getDistances(): string[] {
  const distances = new Set<string>();
  for (const r of allRecords) {
    const d = extractDistance(r.event);
    if (d) distances.add(d);
  }
  return [...distances].sort((a, b) => parseInt(a) - parseInt(b));
}

function extractDistance(event: string): string {
  const match = event.match(/^(\d+)\s/);
  return match ? match[1] : "";
}

function formatLabel(filterId: string, value: string): string {
  if (filterId === "filter-course") return value.toUpperCase();
  if (filterId === "filter-gender") return value.charAt(0).toUpperCase() + value.slice(1);
  return value;
}

// --- Remembered filters (this browser only; localStorage, so nothing is sent to the server) ---

const FILTER_IDS = ["filter-course", "filter-gender", "filter-event", "filter-distance", "filter-year", "filter-age", "filter-team"];
const FILTERS_KEY = "recordFilters";

function saveFilters() {
  try {
    if (!$opt<HTMLInputElement>("#remember-filters")?.checked) {
      localStorage.removeItem(FILTERS_KEY);
      return;
    }
    const saved: Record<string, string> = {};
    for (const id of FILTER_IDS) {
      const v = $opt<HTMLSelectElement>(`#${id}`)?.value;
      if (v) saved[id] = v;
    }
    localStorage.setItem(FILTERS_KEY, JSON.stringify(saved));
  } catch {
    // Storage blocked (private mode): filters just aren't remembered.
  }
}

function restoreFilters() {
  try {
    const raw = localStorage.getItem(FILTERS_KEY);
    if (!raw) return;
    const box = $opt<HTMLInputElement>("#remember-filters");
    if (box) box.checked = true;
    const saved = JSON.parse(raw) as Record<string, string>;
    for (const id of FILTER_IDS) {
      const sel = $opt<HTMLSelectElement>(`#${id}`);
      // A value no longer offered (e.g. a club with no records left) is skipped.
      if (sel && saved[id] && [...sel.options].some((o) => o.value === saved[id])) sel.value = saved[id];
    }
  } catch {
    // Missing or corrupt entry: start with no filters.
  }
}

// --- Events ---

function wireEvents() {
  $<HTMLInputElement>("#search").addEventListener("input", debounce(render, 150));

  for (const id of FILTER_IDS) {
    $opt<HTMLSelectElement>(`#${id}`)?.addEventListener("change", () => {
      saveFilters();
      render();
    });
  }
  $opt<HTMLInputElement>("#remember-filters")?.addEventListener("change", saveFilters);

  for (const th of document.querySelectorAll<HTMLElement>("th[data-sort]")) {
    th.addEventListener("click", () => {
      const key = th.dataset.sort as keyof TeamRecord;
      if (sortKey === key) {
        sortAsc = !sortAsc;
      } else {
        sortKey = key;
        sortAsc = true;
      }
      updateSortIndicators();
      render();
    });
  }
}

function updateSortIndicators() {
  for (const th of document.querySelectorAll<HTMLElement>("th[data-sort]")) {
    th.classList.remove("sort-asc", "sort-desc");
    if (th.dataset.sort === sortKey) {
      th.classList.add(sortAsc ? "sort-asc" : "sort-desc");
    }
  }
}

// --- Filter + Sort + Render ---

function getFiltered(): TeamRecord[] {
  const query = $<HTMLInputElement>("#search").value.toLowerCase();
  const course = $<HTMLSelectElement>("#filter-course").value;
  const gender = $<HTMLSelectElement>("#filter-gender").value;
  const event = $<HTMLSelectElement>("#filter-event").value;
  const distance = $<HTMLSelectElement>("#filter-distance").value;
  const year = $<HTMLSelectElement>("#filter-year").value;
  const age = $<HTMLSelectElement>("#filter-age").value;
  const team = $opt<HTMLSelectElement>("#filter-team")?.value;

  return allRecords.filter((r) => {
    if (course && r.course !== course) return false;
    if (gender && r.gender !== gender) return false;
    if (event && extractStroke(r.event) !== event) return false;
    if (distance && extractDistance(r.event) !== distance) return false;
    if (age && r.ageGroup !== age) return false;
    if (team && r.team !== team) return false;
    if (year && r.year !== year) return false;
    if (query) {
      const haystack = `${r.swimmer} ${r.event} ${r.meet} ${r.team}`.toLowerCase();
      if (!haystack.includes(query)) return false;
    }
    return true;
  });
}

function getSorted(records: TeamRecord[]): TeamRecord[] {
  return [...records].sort((a, b) => {
    let cmp: number;
    if (sortKey === "time") {
      cmp = (a.timeInSeconds ?? 0) - (b.timeInSeconds ?? 0);
    } else {
      cmp = String(a[sortKey] ?? "").localeCompare(String(b[sortKey] ?? ""));
    }
    return sortAsc ? cmp : -cmp;
  });
}

const MAX_ROWS = 500;

function render() {
  const filtered = getFiltered();
  const sorted = getSorted(filtered);

  const tbody = $<HTMLTableSectionElement>("#results tbody");
  const teamCol = !!$opt('th[data-sort="team"]');
  // Thousands of <tr>s make filtering sluggish (state sites have ~18k rows), so cap the table.
  tbody.innerHTML = sorted
    .slice(0, MAX_ROWS)
    .map(
      (r) => `<tr>
      ${teamCol ? `<td>${esc(r.team)}</td>` : ""}<td>${esc(r.event)}</td>
      <td>${swimmerLink(r)}</td>
      <td class="time">${esc(r.time)}</td>
      <td>${esc(r.ageGroup)}</td>
      <td>${esc(r.course.toUpperCase())}</td>
      <td>${esc(capitalize(r.gender))}</td>
      <td>${esc(r.year ?? "")}</td>
      <td>${esc(r.meet)}</td>
    </tr>`
    )
    .join("");

  $<HTMLSpanElement>("#record-count").textContent =
    sorted.length > MAX_ROWS
      ? `Showing the first ${MAX_ROWS} of ${sorted.length}${
          sorted.length < allRecords.length ? ` matching (${allRecords.length} total)` : ""
        } records — search or filter to narrow`
      : `Showing ${sorted.length} of ${allRecords.length} records`;
}

// --- Sheet Renderers ---

function renderEvents(events: SiteEvent[]) {
  const el = $opt<HTMLDivElement>("#events-list");
  if (!el) return;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const upcoming = events.filter((e) => {
    const end = parseEventDate(e.endDate) ?? parseEventDate(e.date);
    return end ? end >= today : true;
  });
  el.innerHTML = upcoming
    .map((e) => {
      const d = parseEventDate(e.date);
      const month = d ? d.toLocaleString("en", { month: "short" }) : "";
      const day = e.endDate ? `${d?.getDate()}-${parseEventDate(e.endDate)?.getDate()}` : String(d?.getDate() ?? "");
      const store = e.url === TEAM_STORE_KEYWORD;
      return `<article class="event-card">
        <div class="event-date"><span class="month">${esc(month)}</span><span class="day">${esc(day)}</span></div>
        <div class="event-info">
          <h3>${e.url && !store ? `<a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.title)}</a>` : esc(e.title)}</h3>
          <p>${esc(e.location)}${e.notes ? " &mdash; " + md(e.notes) : ""}</p>${store && tenant.teamStore ? teamStoreForm(tenant.teamStore, EVENT_STORE_BUTTON) : ""}
        </div>
      </article>`;
    })
    .join("");
}

function parseEventDate(s: string): Date | null {
  if (!s) return null;
  // Parse as local date parts to avoid UTC midnight shifting to previous day
  const [y, m, d] = s.split("-").map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

let galleryEvents: GalleryEvent[] = [];

async function initGallery() {
  if (!$opt("#gallery")) return;
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}gallery/index.json`);
    if (!res.ok) return;
    const data = await res.json();
    galleryEvents = (data.events ?? []) as GalleryEvent[];
  } catch {
    galleryEvents = [];
  }
  galleryEvents = mergeUploads(galleryEvents, await fetchUploads()).filter((e) => e.photos.length || e.videos?.length);
  if (!galleryEvents.length) return;

  $<HTMLElement>("#gallery").hidden = false;
  renderGalleryNav();
  selectGalleryEvent(galleryEvents[0].slug);
  wireGalleryLightbox();
  wireVideoStats();
}

/** Beacons one "play" and one "complete" per uploaded clip per page view (shared/video-stats.ts). */
function wireVideoStats() {
  const detail = $<HTMLDivElement>("#gallery-detail");
  const send = (video: HTMLVideoElement, event: VideoStatEvent) => {
    const src = video.getAttribute("src") ?? "";
    if (!tenant.photoBase || !src.startsWith(tenant.photoBase) || video.dataset[event]) return;
    video.dataset[event] = "1";
    navigator.sendBeacon("/api/video-stats", JSON.stringify({ key: src.slice(tenant.photoBase.length), event }));
  };
  // Media events don't bubble, so listen in the capture phase.
  detail.addEventListener("play", (e) => send(e.target as HTMLVideoElement, "play"), true);
  detail.addEventListener(
    "ended",
    (e) => {
      const video = e.target as HTMLVideoElement;
      let watched = 0;
      for (let i = 0; i < video.played.length; i++) watched += video.played.end(i) - video.played.start(i);
      // Seeking to the end also fires "ended"; only count clips mostly played through.
      if (watched >= 0.9 * video.duration) send(video, "complete");
    },
    true
  );
}

/** Member uploads from the photo bucket (shared/photos.ts); fetched directly, no Function. */
async function fetchUploads(): Promise<PhotoIndex | null> {
  if (!tenant.photoBase) return null;
  try {
    const res = await fetch(`${tenant.photoBase}${indexKey(tenant.slug)}`, { cache: "no-cache" });
    return res.ok ? ((await res.json()) as PhotoIndex) : null;
  } catch {
    return null;
  }
}

function mergeUploads(events: GalleryEvent[], uploads: PhotoIndex | null): GalleryEvent[] {
  if (!uploads?.events.length) return events;
  const merged = events.map((e) => ({ ...e, photos: [...e.photos] }));
  for (const u of uploads.events) {
    const photos = u.photos.map((p) => ({
      file: "",
      caption: p.caption,
      src: tenant.photoBase + p.key,
      thumb: tenant.photoBase + p.thumb,
    }));
    const videos = (u.videos ?? []).map((v) => ({
      src: tenant.photoBase + v.key,
      poster: tenant.photoBase + v.poster,
      caption: v.caption,
    }));
    const existing = merged.find((e) => e.slug === u.slug);
    if (existing) {
      existing.photos.push(...photos);
      existing.videos = [...(existing.videos ?? []), ...videos];
    } else {
      merged.push({ slug: u.slug, name: u.name, date: u.date, description: "", type: u.type, course: u.course, photos, videos });
    }
  }
  // Newest first; undated events (e.g. "Miscellaneous") last.
  return merged.sort((a, b) => (b.date || "0").localeCompare(a.date || "0"));
}

function renderGalleryNav() {
  const nav = $<HTMLDivElement>("#gallery-nav");
  nav.innerHTML = galleryEvents
    .map((evt) => {
      const d = parseEventDate(evt.date);
      const dateLabel = d
        ? d.toLocaleDateString("en-US", { month: "short", year: "numeric" })
        : "";
      const typeClass = evt.type === "social" ? "gallery-tab-social" : "gallery-tab-meet";
      return `<button class="gallery-tab ${typeClass}" data-slug="${esc(evt.slug)}">
        <span class="gallery-tab-name">${esc(evt.name)}</span>
        ${dateLabel ? `<span class="gallery-tab-date">${esc(dateLabel)}</span>` : ""}
      </button>`;
    })
    .join("");

  nav.addEventListener("click", (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>(".gallery-tab");
    if (btn?.dataset.slug) selectGalleryEvent(btn.dataset.slug);
  });
}

function selectGalleryEvent(slug: string) {
  const evt = galleryEvents.find((e) => e.slug === slug);
  if (!evt) return;

  // Update active tab
  for (const tab of document.querySelectorAll<HTMLButtonElement>(".gallery-tab")) {
    tab.classList.toggle("active", tab.dataset.slug === slug);
  }

  const detail = $<HTMLDivElement>("#gallery-detail");
  const base = `${import.meta.env.BASE_URL}gallery/${evt.slug}/`;

  const d = parseEventDate(evt.date);
  const dateStr = d
    ? d.toLocaleDateString("en-US", { year: "numeric", month: "long", day: "numeric" })
    : "";

  const videos = evt.videos ?? [];
  // preload="none": nothing downloads until someone presses play.
  const hiddenVideos = Math.max(0, videos.length - tenant.videosShown);
  const videosHtml = videos
    .map(
      (v, i) => `<figure class="gallery-photo gallery-video"${i >= tenant.videosShown ? " hidden" : ""}>
          <video controls playsinline preload="none" poster="${esc(v.poster)}" src="${esc(v.src)}" aria-label="${esc(v.caption || evt.name)}"></video>
          ${v.caption ? `<figcaption>${esc(v.caption)}</figcaption>` : ""}
        </figure>`
    )
    .join("");
  const photosHtml = evt.photos.length || videos.length
    ? videosHtml + evt.photos
        .map(
          (p) => `<figure class="gallery-photo">
          <img src="${esc(p.thumb ?? p.src ?? base + p.file)}" data-full="${esc(p.src ?? base + p.file)}" alt="${esc(p.caption || evt.name)}" loading="lazy" />
          ${p.caption ? `<figcaption>${esc(p.caption)}</figcaption>` : ""}
        </figure>`
        )
        .join("")
    : `<p class="gallery-empty">No photos yet — drop images into the <code>${esc(evt.slug)}</code> folder and run <code>hatch run gallery-index</code>.</p>`;

  const records = findMatchingRecords(evt.name, evt.course);
  const recordsHtml =
    evt.type === "meet" && records.length
      ? `<details class="gallery-records">
          <summary>Team Records from This Meet (${records.length})</summary>
          <div class="table-wrap">
            <table>
              <thead><tr>
                <th>Event</th><th>Swimmer</th><th>Time</th>
                <th>Age Group</th><th>Gender</th>
              </tr></thead>
              <tbody>${records
                .sort((a, b) => a.event.localeCompare(b.event))
                .map(
                  (r) => `<tr>
                  <td>${esc(r.event)}</td>
                  <td>${esc(r.swimmer)}</td>
                  <td class="time">${esc(r.time)}</td>
                  <td>${esc(r.ageGroup)}</td>
                  <td>${esc(capitalize(r.gender))}</td>
                </tr>`
                )
                .join("")}</tbody>
            </table>
          </div>
        </details>`
      : "";

  detail.innerHTML = `
    <div class="gallery-event-header">
      <h3>${esc(evt.name)}</h3>
      <div class="gallery-event-meta">
        ${dateStr ? `<span class="gallery-date">${esc(dateStr)}</span>` : ""}
        <span class="badge ${evt.type === "social" ? "badge-social" : "badge-meet"}">${esc(evt.type)}</span>
      </div>
    </div>
    ${evt.description ? `<p class="gallery-description">${md(evt.description)}</p>` : ""}
    <div class="gallery-photos ${evt.photos.length + videos.length === 1 ? "gallery-photos-single" : ""}">${photosHtml}</div>
    ${hiddenVideos ? `<button type="button" class="btn btn-primary gallery-show-all">Show all ${videos.length} videos</button>` : ""}
    ${recordsHtml}
  `;
}

function findMatchingRecords(meet: string, course: string): TeamRecord[] {
  const meetLower = meet.toLowerCase();
  return allRecords.filter((r) => {
    if (!r.meet) return false;
    const rMeet = r.meet.toLowerCase();
    if (course && r.course.toLowerCase() !== course) return false;
    return rMeet.includes(meetLower) || meetLower.includes(rMeet);
  });
}

function wireGalleryLightbox() {
  $<HTMLDivElement>("#gallery-detail").addEventListener("click", (e) => {
    const showAll = (e.target as HTMLElement).closest(".gallery-show-all");
    if (showAll) {
      for (const fig of document.querySelectorAll<HTMLElement>("#gallery-detail .gallery-video[hidden]")) fig.hidden = false;
      showAll.remove();
      return;
    }
    const img = (e.target as HTMLElement).closest(".gallery-photo img") as HTMLImageElement | null;
    if (!img) return;
    const overlay = document.createElement("div");
    overlay.className = "gallery-lightbox";
    overlay.innerHTML = `<img src="${esc(img.dataset.full || img.src)}" alt="${esc(img.alt)}" />`;
    overlay.addEventListener("click", () => overlay.remove());
    document.body.appendChild(overlay);
  });
}

function renderSchedule(entries: ScheduleEntry[]) {
  const el = $opt<HTMLDivElement>("#schedule-grid");
  if (!el) return;
  el.innerHTML = entries
    .map((e) => {
      const badgeClass = e.type?.toLowerCase().includes("closed") ? "badge-closed" : "badge-open";
      const location = e.location?.trim();
      return `<div class="schedule-card">
        <div class="schedule-day">${esc(e.day)}</div>
        <div class="schedule-time">${esc(e.time)}</div>
        ${e.type?.trim() ? `<span class="badge ${badgeClass}">${esc(e.type)}</span>` : ""}
        ${location ? `<div class="schedule-location">${esc(location)}</div>` : ""}
      </div>`;
    })
    .join("");
}

function locationSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

async function initLocationInfo(
  schedule: ScheduleEntry[],
  content: Record<string, string>
) {
  const container = $opt<HTMLDivElement>("#location-info");
  if (!container) return;
  container.innerHTML = "";

  const uniqueLocations = [
    ...new Map(
      schedule
        .map((s) => s.location?.trim())
        .filter((l): l is string => !!l)
        .map((l) => [locationSlug(l), l])
    ).entries(),
  ];
  if (!uniqueLocations.length) return;

  let locationsByslug = new Map<string, LocationEntry>();
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}locations/index.json`);
    if (res.ok) {
      const data = await res.json();
      for (const loc of (data.locations ?? []) as LocationEntry[]) {
        locationsByslug.set(loc.slug, loc);
      }
    }
  } catch {
    // ignore
  }

  const sections: string[] = [];
  for (const [slug, name] of uniqueLocations) {
    const loc = locationsByslug.get(slug);
    const photos = loc?.photos ?? [];
    const infoHtml = (content[`location_info_${slug}`] ?? "").trim();
    if (!photos.length && !infoHtml) continue;

    const base = `${import.meta.env.BASE_URL}locations/${slug}/`;
    const photosHtml = photos.length
      ? `<div class="location-photos">${photos
          .map(
            (p) => `<figure class="location-photo">
              <img src="${esc(base + p.file)}" alt="${esc(p.caption || name)}" loading="lazy" />
              ${p.caption ? `<figcaption>${esc(p.caption)}</figcaption>` : ""}
            </figure>`
          )
          .join("")}</div>`
      : "";

    sections.push(`<details class="location-section">
      <summary><span class="location-pin">📍</span> ${esc(name)}</summary>
      <div class="location-body">
        ${infoHtml ? `<div class="location-text">${infoHtml}</div>` : ""}
        ${photosHtml}
      </div>
    </details>`);
  }

  container.innerHTML = sections.join("");

  container.addEventListener("click", (e) => {
    const img = (e.target as HTMLElement).closest(".location-photo img") as HTMLImageElement | null;
    if (!img) return;
    const overlay = document.createElement("div");
    overlay.className = "gallery-lightbox";
    overlay.innerHTML = `<img src="${esc(img.dataset.full || img.src)}" alt="${esc(img.alt)}" />`;
    overlay.addEventListener("click", () => overlay.remove());
    document.body.appendChild(overlay);
  });
}

function renderBoard(members: BoardMember[]) {
  const el = $opt<HTMLDivElement>("#board-grid");
  if (!el) return;
  el.innerHTML = members
    .map(
      (m) => `<div class="board-card">
        <div class="board-role">${esc(m.role)}</div>
        <div class="board-name">${esc(m.name)}</div>
      </div>`
    )
    .join("");
}

function renderFAQ(entries: FAQEntry[]) {
  const el = $opt<HTMLDivElement>("#faq-list");
  if (!el) return;
  el.innerHTML = entries
    .map(
      (e) => `<details class="faq-item">
        <summary>${esc(e.question)}</summary>
        <div class="faq-answer">${md(e.answer)}</div>
      </details>`
    )
    .join("");
}

function renderContent(content: Record<string, string>) {
  const setHtml = (sel: string, html: string) => {
    const el = $opt(sel);
    if (el) el.innerHTML = html;
  };
  if (content.hero_sub) setHtml("#hero-sub", md(content.hero_sub));
  if (content.hero_tagline) setHtml("#hero-tagline", md(content.hero_tagline));
  const el = $opt<HTMLDivElement>("#about-text");
  if (content.about_text && el) {
    const paragraphs = [content.about_text, content.about_text_2, content.about_text_3].filter(Boolean);
    el.innerHTML = paragraphs.map((p) => `<p>${md(p)}</p>`).join("");
  }
  if (content.schedule_note) setHtml("#schedule-note", md(content.schedule_note));
  if (content.alert_message?.trim()) {
    const banner = $<HTMLDivElement>("#site-alert");
    $<HTMLSpanElement>("#site-alert-text").innerHTML = md(content.alert_message);
    banner.hidden = false;
    $<HTMLButtonElement>("#site-alert-dismiss").addEventListener("click", () => {
      banner.hidden = true;
    });
  }
}

// --- Helpers ---

function esc(s: string): string {
  const d = document.createElement("div");
  d.textContent = s ?? "";
  return d.innerHTML;
}

function capitalize(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : "";
}

function debounce(fn: () => void, ms: number) {
  let timer: ReturnType<typeof setTimeout>;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(fn, ms);
  };
}

// --- Mobile nav ---

function wireMobileNav() {
  const toggle = document.querySelector<HTMLButtonElement>(".nav-toggle");
  const links = document.querySelector<HTMLUListElement>(".nav-links");
  if (!toggle || !links) return;

  toggle.addEventListener("click", () => links.classList.toggle("open"));

  for (const a of links.querySelectorAll("a")) {
    a.addEventListener("click", () => links.classList.remove("open"));
  }
}

// --- Go ---
wireMobileNav();
initThemePreview();
init();
