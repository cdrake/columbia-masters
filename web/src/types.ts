export interface SiteEvent {
  date: string;
  endDate: string;
  title: string;
  location: string;
  notes: string;
  url: string;
}

export interface ScheduleEntry {
  day: string;
  time: string;
  type?: string;
  location?: string;
}

export interface BoardMember {
  role: string;
  name: string;
}

export interface SiteContent {
  key: string;
  value: string;
}

export interface FAQEntry {
  question: string;
  answer: string;
}

export interface LocationEntry {
  slug: string;
  name: string;
  /** Static photos use `file` (under gallery/<slug>/); member uploads carry full URLs. */
  photos: { file: string; caption: string; src?: string; thumb?: string }[];
}

export interface GalleryEvent {
  slug: string;
  name: string;
  date: string;
  description: string;
  type: "meet" | "social";
  course: string;
  /** Static photos use `file` (under gallery/<slug>/); member uploads carry full URLs. */
  photos: { file: string; caption: string; src?: string; thumb?: string }[];
  /** Member-uploaded videos (full URLs into the photo bucket). */
  videos?: { src: string; poster: string; caption: string }[];
}

export interface TeamRecord {
  id: string;
  team: string;
  event: string;
  course: string;
  gender: string;
  ageGroup: string;
  time: string;
  timeInSeconds: number;
  swimmer: string;
  /** Permanent USMS member ID, when scraped. */
  swimmerId?: string | null;
  date: string | null;
  meet: string;
  year: string | null;
}
