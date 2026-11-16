/** One sentence-ish piece of the transcript, timed against the recording. */
export type Segment = {
  id: string;
  start: number;
  end: number;
  text: string;
  rawText: string;
  /** Automatic speaker tag such as "2A". Only comparable inside one window. */
  speaker: string;
  edited: boolean;
};

/** A stretch of continuous capture: wall-clock time mapped to audio time. */
export type RecordingSegment = {
  wallStart: string;
  wallEnd: string;
  mediaStart: number;
  mediaEnd: number;
};

export type Placement = {
  /** Seconds into the recording, or null when the photo is not on the timeline. */
  at: number | null;
  /** clock: from the photo's capture time. content: matched by the model. */
  /** frame: taken from the video itself, at the moment the slide came on screen. */
  source: "clock" | "manual" | "content" | "frame" | "none";
  /** Why a photo is off the timeline, or "gap" when taken during a pause. */
  reason: "" | "no-time" | "no-start" | "before" | "after" | "gap";
};

export type PhotoAnalysis = {
  title: string;
  text: string;
  description: string;
  unreadable: string[];
};

export type Photo = {
  id: string;
  name: string;
  original: string;
  display: string;
  sha256: string;
  /** Local capture time from EXIF, "YYYY-MM-DDTHH:MM:SS". Never an upload time. */
  captureTime: string | null;
  /** UTC offset recorded by the camera, e.g. "-05:00". */
  captureOffset: string | null;
  placement: Placement;
  analysis?: PhotoAnalysis;
};

/** A line the attendee typed in the notepad while listening. */
export type TypedNote = {
  /** Seconds into the recording when the line was begun. */
  at: number;
  text: string;
};

/** Something the attendee asked for help with while listening. */
export type AskNote = {
  /** Seconds into the recording when it was asked. */
  at: number;
  /** suggest: questions to put to the speaker. ask: a question about the talk. */
  kind: "suggest" | "ask";
  /** What the attendee typed; empty for "suggest". */
  question: string;
  /** What came back, from a rough transcript of the minutes before. */
  answer: string;
};

/** A short brief of a page that has only text: no recording, no timeline. */
export type Brief = {
  /** `url` is null when the text was pasted in. */
  source: { url: string | null; title: string; site: string; author: string };
  /** The readable text the brief is written from. */
  text: string;
  /** Links found in that text, the only ones a brief may point at. */
  links: { text: string; url: string }[];
  result?: {
    summary: string;
    sections: { heading: string; points: string[] }[];
    /** Word for word from the text. */
    quotes: string[];
    links: { label: string; url: string }[];
    generatedAt: string;
    model: string;
  };
};

export type Block = {
  id: string;
  heading: string;
  start: number;
  end: number;
  /** What the speaker said. */
  points: string[];
  photoIds: string[];
  /** What the photographed slide adds beyond the speech. */
  slideNote: string;
  /** A verbatim line from the transcript, or "". */
  quote: string;
};

export type Talk = {
  id: string;
  /** "other" covers breaks and housekeeping: listed, but without notes. */
  kind: "talk" | "other";
  title: string;
  speaker: string;
  start: number;
  end: number;
  summary: string;
  blocks: Block[];
  takeaways: string[];
  mentions: { name: string; detail: string }[];
  /** Written by the attendee. Never generated, never overwritten. */
  myNote: string;
  edited: boolean;
};

export type Notes = {
  talks: Talk[];
  generatedAt: string;
  /** The evidence revision these notes were woven from. */
  evidenceRevision: number;
  model: string;
};

export type AudioPart = {
  name: string;
  original: string;
  file: string;
  sha256: string;
  duration: number;
  captureId?: string;
  /** Recorded with the browser's echo cancellation and noise suppression on. */
  processing?: boolean;
};

export type Job = {
  status: "idle" | "running" | "completed" | "error" | "cancelled";
  /** "fetch" is the download of a recording brought in from a link. */
  /** "slides" pulls frames from a linked video. "brief" summarises a page. */
  stage:
    | ""
    | "fetch"
    | "slides"
    | "transcribe"
    | "photos"
    | "outline"
    | "notes"
    | "brief";
  done: number;
  total: number;
  error?: string;
};

export type Session = {
  schema: 2;
  id: string;
  title: string;
  /** True until the attendee renames it; lets weaving suggest a better title. */
  titleAuto: boolean;
  createdAt: string;
  revision: number;
  evidenceRevision: number;
  mode: "live" | "fixture";
  recordingStart: string | null;
  /** Where recordingStart came from. "file" and "pin" are worth double-checking. */
  startSource: "capture" | "file" | "manual" | "pin" | null;
  /** UTC offset assumed for photos whose EXIF has none. */
  photoTimezone: string;
  /** Seconds added to every photo's clock time. */
  deviceOffset: number;
  recordingSegments: RecordingSegment[];
  audio?: {
    playback: string;
    duration: number;
    parts: AudioPart[];
    /** Loudness envelope, 0–100, for drawing the timeline. */
    peaks: number[];
  };
  /** Set when the recording was brought in from a web page. */
  link?: {
    url: string;
    title: string;
    site: string;
    author: string;
    /** The transcript is the video's own captions, not a transcription. */
    captions?: "manual" | "auto";
  };
  /** Set when this notebook is a brief of a page rather than a recording. */
  brief?: Brief;
  /** Moments the attendee flagged while listening, in recording seconds. */
  marks: number[];
  /** What the attendee typed while listening, line by line, in time order. */
  typed: TypedNote[];
  /** What the attendee asked while listening, in time order. */
  asks: AskNote[];
  captureWarnings: string[];
  photos: Photo[];
  /** Transcription plan: audio is cut at pauses and each window is checkpointed. */
  windows: { start: number; end: number; done: boolean }[];
  transcript: Segment[];
  notes?: Notes;
  /** The notes replaced by the last weave, kept so it can be undone. */
  previousNotes?: Notes;
  job: Job;
};

export type Summary = {
  id: string;
  title: string;
  createdAt: string;
  mode: Session["mode"];
  kind: "talk" | "brief";
  /** For a brief: where the page came from. */
  site: string;
  duration: number | null;
  photoCount: number;
  talkCount: number;
  thumbs: string[];
  state: "empty" | "ready" | "weaving" | "woven" | "error";
};

export type Config = {
  captureVersion: number;
  configured: boolean;
  transcriptionModel: string;
  notesModel: string;
  budget: { limit: number; reserved: number };
  ffmpeg: boolean;
  /** yt-dlp is installed, so recordings can be brought in from a link. */
  links: boolean;
  limits: { photos: number; audioSeconds: number };
};

/** What the browser sends alongside a recording it captured. */
export type CaptureMetadata = {
  id: string;
  startedAt: string;
  intervals: RecordingSegment[];
  interrupted: boolean;
  warnings: string[];
  /** Flagged moments, in seconds of this capture's own audio. */
  marks: number[];
  /** Lines typed in the notepad, timed the same way. */
  typed: TypedNote[];
  asks?: AskNote[];
  /** The browser's echo cancellation and noise suppression were on. */
  processing?: boolean;
};

/** The answer to one press of Ask while listening. */
export type AskReply = {
  kind: AskNote["kind"];
  /** One entry per suggested question, or the answer as a single entry. */
  lines: string[];
  /** The stretch of the recording that was read, in seconds. */
  from: number;
  to: number;
};

export const ASK_LIMITS = { question: 500, answer: 4000, turns: 100 };

export const LIMITS = { photos: 60, audioSeconds: 3 * 60 * 60 };

/** 75 -> "1:15", 3725 -> "1:02:05". */
export function clock(seconds: number) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const two = (n: number) => n.toString().padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
