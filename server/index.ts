import "./config.js";
import express from "express";
import { createServer as createHttpServer } from "node:http";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { zipSync, strToU8 } from "fflate";
import { z } from "zod";
import {
  sessions,
  createSession,
  dir,
  save,
  removeSession,
  budget,
  recoverOnStartup,
} from "./store.js";
import {
  convertAudio,
  duration,
  hash,
  hashFile,
  hasFFmpeg,
  importPhoto,
  joinAudio,
  peaks,
  probe,
} from "./media.js";
import {
  byTimeline,
  captureInstant,
  fitIntervals,
  placePhoto,
  placePhotos,
  wallAt,
} from "../shared/timeline.js";
import { startWeave, cancelJob, jobs } from "./jobs.js";
import { ask, forget } from "./ask.js";
import { startBrief } from "./brief.js";
import { captionSegments } from "./captions.js";
import { fetchPage, PAGE_LIMITS } from "./page.js";
import { slideFrames } from "./slides.js";
import { notesModel, transcriptionModel, safeError } from "./provider.js";
import { audioName, exportHtml, manifest } from "./export.js";
import { fixture } from "./fixture.js";
import {
  captions,
  download,
  explain,
  hasYtDlp,
  inspect,
  parseLink,
  type LinkInfo,
} from "./link.js";
import { ASK_LIMITS, LIMITS, clock } from "../shared/types.js";
import { TYPED_LIMITS } from "../shared/notepad.js";
import type {
  RecordingSegment,
  Session,
  Summary,
  TypedNote,
} from "../shared/types.js";

export const app = express();
const token = randomUUID();
const port = Number(process.env.PORT || 3000);
const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
app.use((req, res, next) => {
  if (!allowedHosts.has(req.headers.host || ""))
    return res.status(403).json({ error: "Localhost access only." });
  if (
    req.headers.origin &&
    ![`http://localhost:${port}`, `http://127.0.0.1:${port}`].includes(
      req.headers.origin,
    )
  )
    return res
      .status(403)
      .json({ error: "Cross-origin requests are blocked." });
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (req.path.startsWith("/api")) {
    res.setHeader("Cache-Control", "no-store");
    if (!["GET", "HEAD"].includes(req.method)) {
      const supplied = Buffer.from(req.header("X-TalkWeave-Token") || "");
      const expected = Buffer.from(token);
      if (
        supplied.length !== expected.length ||
        !timingSafeEqual(supplied, expected)
      )
        return res.status(403).json({ error: "stale-token" });
    }
  }
  next();
});
app.use(express.json({ limit: "2mb" }));
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 400 * 1024 * 1024, files: 1, fields: 2 },
});
const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 40 * 1024 * 1024, files: 1, fields: 0 },
});

const fail = (message: string, status = 400) =>
  Object.assign(new Error(message), { status });
const idSchema = z.string().uuid();
function session(id: unknown) {
  const s = sessions.get(idSchema.parse(id));
  if (!s) throw fail("That notebook no longer exists.", 404);
  return s;
}
const imports = new Set<string>();
function idle(s: Session) {
  if (jobs.has(s.id))
    throw fail(
      "Wait for weaving to finish, or cancel it, before changing this notebook.",
      409,
    );
  if (imports.has(s.id))
    throw fail("Still saving the last file. Try again in a moment.", 409);
}
/** A brief is a page of text: it has no recording, photos or weave. */
function talk(s: Session) {
  if (s.brief)
    throw fail(
      "This notebook is a brief of a page. Start a new notebook for a recording.",
    );
}
const date = z.string().datetime({ offset: true });
const offset = z.string().regex(/^(Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/);
const interval = z.object({
  wallStart: date,
  wallEnd: date,
  mediaStart: z.number().nonnegative(),
  mediaEnd: z.number().nonnegative(),
});
const marksSchema = z.array(z.number().nonnegative()).max(500).default([]);
const typedSchema = z
  .array(
    z.object({
      at: z.number().nonnegative(),
      text: z.string().max(TYPED_LIMITS.characters),
    }),
  )
  .max(TYPED_LIMITS.lines)
  .default([]);
const askKind = z.enum(["suggest", "ask"]);
const captureSchema = z.object({
  id: z.string().uuid(),
  startedAt: date,
  intervals: z.array(interval).max(2000),
  interrupted: z.boolean(),
  warnings: z.array(z.string().max(1000)).max(100),
  marks: marksSchema,
  typed: typedSchema,
  asks: z
    .array(
      z.object({
        at: z.number().nonnegative(),
        kind: askKind,
        question: z.string().max(ASK_LIMITS.question),
        answer: z.string().max(ASK_LIMITS.answer),
      }),
    )
    .max(ASK_LIMITS.turns)
    .default([]),
  processing: z.boolean().optional(),
});

const summary = (s: Session): Summary => ({
  id: s.id,
  title: s.title,
  createdAt: s.recordingStart || s.createdAt,
  mode: s.mode,
  kind: s.brief ? "brief" : "talk",
  site: s.brief?.source.site ?? "",
  duration: s.audio?.duration ?? null,
  photoCount: s.photos.length,
  talkCount: s.notes?.talks.filter((t) => t.kind === "talk").length ?? 0,
  thumbs: byTimeline(s.photos)
    .slice(0, 4)
    .map((p) => p.display),
  state:
    s.job.status === "running"
      ? "weaving"
      : s.notes || s.brief?.result
        ? "woven"
        : s.job.status === "error"
          ? "error"
          : s.audio || s.brief
            ? "ready"
            : "empty",
});

app.get("/api/config", async (_req, res) =>
  res.json({
    token,
    captureVersion: 2,
    configured: !!process.env.OPENAI_API_KEY,
    transcriptionModel: transcriptionModel(),
    notesModel: notesModel(),
    budget: budget(),
    ffmpeg: await hasFFmpeg(),
    links: await hasYtDlp(),
    limits: LIMITS,
  }),
);
app.get("/api/sessions", (_req, res) =>
  res.json(
    [...sessions.values()]
      .map(summary)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  ),
);
app.post("/api/sessions", (req, res) => {
  const body = z
    .object({
      title: z.string().trim().min(1).max(200),
      titleAuto: z.boolean().optional(),
      timezone: offset.optional(),
    })
    .parse(req.body);
  res.status(201).json(
    createSession(body.title, {
      titleAuto: body.titleAuto,
      timezone: body.timezone,
    }),
  );
});
app.post("/api/fixture", async (_req, res) =>
  res.status(201).json(await fixture()),
);
app.get("/api/sessions/:id", (req, res) => res.json(session(req.params.id)));

app.patch("/api/sessions/:id", (req, res) => {
  const s = session(req.params.id);
  idle(s);
  const patch = z
    .object({
      title: z.string().trim().min(1).max(200).optional(),
      recordingStart: date.nullable().optional(),
      photoTimezone: offset.optional(),
      deviceOffset: z.number().min(-86400).max(86400).optional(),
    })
    .parse(req.body);
  if (patch.title !== undefined && patch.title !== s.title) {
    s.title = patch.title;
    s.titleAuto = false;
  }
  let timing = false;
  if (patch.recordingStart !== undefined) {
    if (s.startSource === "capture")
      throw fail(
        "This recording was made here, so its start time is already exact. Use the photo clock adjustment instead.",
      );
    s.recordingStart = patch.recordingStart;
    s.startSource = patch.recordingStart ? "manual" : null;
    s.recordingSegments =
      patch.recordingStart && s.audio
        ? [wholeRecording(patch.recordingStart, s.audio.duration)]
        : [];
    timing = true;
  }
  if (
    patch.photoTimezone !== undefined &&
    patch.photoTimezone !== s.photoTimezone
  ) {
    s.photoTimezone = patch.photoTimezone;
    timing = true;
  }
  if (
    patch.deviceOffset !== undefined &&
    patch.deviceOffset !== s.deviceOffset
  ) {
    s.deviceOffset = patch.deviceOffset;
    timing = true;
  }
  if (timing) {
    s.evidenceRevision++;
    placePhotos(s);
  }
  save(s);
  res.json(s);
});

const wholeRecording = (start: string, seconds: number): RecordingSegment => ({
  wallStart: new Date(start).toISOString(),
  wallEnd: new Date(Date.parse(start) + seconds * 1000).toISOString(),
  mediaStart: 0,
  mediaEnd: seconds,
});

const AUDIO_TYPES = [
  ".mp3",
  ".m4a",
  ".wav",
  ".mp4",
  ".webm",
  ".ogg",
  ".flac",
  ".mpeg",
  ".mpga",
  ".aac",
  ".caf",
  ".mov",
];

/**
 * Add a recording to a notebook: normalise it, join it to any earlier part,
 * and map its clock onto the audio. `place` puts the source file in the
 * notebook's folder under the name it is given.
 */
async function attachAudio(
  s: Session,
  input: {
    name: string;
    ext: string;
    sha256: string;
    place: (file: string) => void;
    /** A download has no wall-clock start worth reading from the file. */
    untimed?: boolean;
  },
  capture?: z.infer<typeof captureSchema>,
  signal?: AbortSignal,
) {
  const n = (s.audio?.parts.length || 0) + 1;
  const original = `recording-${n}${input.ext}`;
  const partFile = `part-${n}.mp3`;
  const joined = `audio-${n}.mp3`;
  const created: string[] = [];
  const at = (name: string) => path.join(dir(s.id), name);
  try {
    created.push(original);
    input.place(at(original));
    // Browser recordings often carry no length in their header, so measure
    // the decoded result instead. Never count chunks.
    await convertAudio(at(original), at(partFile), signal);
    created.push(partFile);
    signal?.throwIfAborted();
    const length = await duration(at(partFile));
    const before = s.audio?.duration ?? 0;
    if (before + length > LIMITS.audioSeconds)
      throw fail(
        `A notebook holds up to ${LIMITS.audioSeconds / 3600} hours of audio. Start a new notebook for the rest.`,
      );
    let playback = partFile;
    let total = length;
    if (s.audio) {
      await joinAudio(
        [...s.audio.parts.map((p) => at(p.file)), at(partFile)],
        at(joined),
      );
      created.push(joined);
      playback = joined;
      total = await duration(at(joined));
    }
    // Map this part's wall-clock time onto its place in the audio.
    let segments: RecordingSegment[] = [];
    let source: Session["startSource"] = null;
    const warnings: string[] = [];
    const marks: number[] = [];
    const typed: TypedNote[] = [];
    const asks: Session["asks"] = [];
    if (capture) {
      const fitted = fitIntervals(capture.intervals, capture.startedAt, length);
      segments = fitted.segments;
      source = "capture";
      marks.push(
        ...capture.marks.map((m) => Math.min(length, m * fitted.scale)),
      );
      typed.push(
        ...capture.typed
          .map((note) => ({
            at: Math.min(length, note.at * fitted.scale),
            text: note.text.trim(),
          }))
          .filter((note) => note.text),
      );
      asks.push(
        ...capture.asks.map((turn) => ({
          ...turn,
          at: Math.min(length, turn.at * fitted.scale),
        })),
      );
      warnings.push(...capture.warnings);
      if (!fitted.exact)
        warnings.push(
          "This recording was interrupted, so its timing is approximate. If photos look out of place, open one and line it up by ear.",
        );
    } else if (!input.untimed) {
      const { createdAt } = await probe(at(original));
      if (createdAt) {
        segments = [wholeRecording(createdAt, length)];
        source = "file";
      }
    }
    segments = segments.map((v) => ({
      ...v,
      mediaStart: before + v.mediaStart,
      mediaEnd: Math.min(total, before + v.mediaEnd),
    }));
    const lastWall =
      Date.parse(s.recordingSegments.at(-1)?.wallEnd ?? "") || -Infinity;
    if (segments.length && Date.parse(segments[0].wallStart) < lastWall) {
      segments = [];
      warnings.push(
        "This part's clock overlaps the earlier recording, so photos taken during it cannot be placed automatically.",
      );
    }
    const stale =
      s.audio && s.audio.playback !== s.audio.parts[0].file
        ? s.audio.playback
        : null;
    s.audio = {
      playback,
      duration: total,
      parts: [
        ...(s.audio?.parts || []),
        {
          name: input.name,
          original,
          file: partFile,
          sha256: input.sha256,
          duration: length,
          captureId: capture?.id,
          ...(capture?.processing ? { processing: true } : {}),
        },
      ],
      peaks: await peaks(at(playback)).catch(() => []),
    };
    s.recordingSegments.push(...segments);
    if (!s.recordingStart && s.recordingSegments.length) {
      s.recordingStart = s.recordingSegments[0].wallStart;
      s.startSource = source;
    }
    s.marks.push(...marks.map((m) => before + m));
    s.typed.push(...typed.map((note) => ({ ...note, at: before + note.at })));
    s.typed.sort((a, b) => a.at - b.at);
    s.asks.push(...asks.map((turn) => ({ ...turn, at: before + turn.at })));
    s.asks.sort((a, b) => a.at - b.at);
    if (capture) forget(capture.id);
    s.captureWarnings.push(
      ...warnings.filter((w) => !s.captureWarnings.includes(w)),
    );
    s.evidenceRevision++;
    placePhotos(s);
    save(s);
    if (stale && fs.existsSync(at(stale))) fs.unlinkSync(at(stale));
  } catch (e) {
    for (const file of created)
      if (fs.existsSync(at(file))) fs.unlinkSync(at(file));
    throw e;
  }
}

app.post(
  "/api/sessions/:id/audio",
  upload.single("audio"),
  async (req, res) => {
    const s = session(req.params.id);
    idle(s);
    talk(s);
    const capture = req.body?.capture
      ? captureSchema.parse(JSON.parse(req.body.capture))
      : undefined;
    // The browser retries a save whose response it never saw.
    if (capture && s.audio?.parts.some((p) => p.captureId === capture.id))
      return res.json(s);
    if (s.audio && !capture)
      throw fail(
        "This notebook already has a recording. Start a new notebook for a different one.",
      );
    if (!req.file) throw fail("Choose an audio file.");
    const ext = path.extname(req.file.originalname).toLowerCase();
    if (!AUDIO_TYPES.includes(ext))
      throw fail(
        "That file type isn't supported. Use an audio recording such as M4A, MP3, WAV or WebM.",
      );
    imports.add(s.id);
    const buffer = req.file.buffer;
    try {
      await attachAudio(
        s,
        {
          name: path.basename(req.file.originalname),
          ext,
          sha256: hash(buffer),
          place: (file) => fs.writeFileSync(file, buffer, { mode: 0o600 }),
        },
        capture,
      );
      res.json(s);
    } finally {
      imports.delete(s.id);
    }
  },
);

/**
 * Bring in what is behind a web page. The page is checked before this
 * answers, so a bad link fails at once. A page that plays something has its
 * sound downloaded as a job, and weaving follows on its own when a key is
 * set. A page with nothing to play but text to read becomes a brief instead.
 */
app.post("/api/sessions/:id/link", async (req, res) => {
  const s = session(req.params.id);
  idle(s);
  talk(s);
  if (s.mode === "fixture") throw fail("The sample notebook is read-only.");
  if (s.audio)
    throw fail(
      "This notebook already has a recording. Start a new notebook for a different one.",
    );
  const body = z
    .object({
      url: z.string().max(2000),
      /** Also pull the slides out of the video's picture. */
      slides: z.boolean().default(false),
      /** Use the page's own captions instead of transcribing, when it has them. */
      captions: z.boolean().default(false),
    })
    .parse(req.body);
  const url = parseLink(body.url);
  imports.add(s.id);
  let info: LinkInfo | undefined;
  let page: Awaited<ReturnType<typeof fetchPage>> | undefined;
  try {
    try {
      info = await inspect(url);
    } catch (e) {
      if (!(e instanceof Error && "noMedia" in e && e.noMedia)) throw e;
      page = await fetchPage(url);
    }
  } finally {
    imports.delete(s.id);
  }
  if (!sessions.has(s.id)) throw fail("That notebook no longer exists.", 404);
  idle(s);
  if (page) {
    openBrief(s, page);
    return res.status(202).json(s);
  }
  const { duration: _length, video, subtitles, ...link } = info!;
  s.link = link;
  if (s.titleAuto) {
    s.title = link.title;
    s.titleAuto = false;
  }
  const controller = new AbortController();
  const { signal } = controller;
  s.job = { status: "running", stage: "fetch", done: 0, total: 100 };
  save(s);
  const progress = (stage: "fetch" | "slides") => (percent: number) => {
    if (signal.aborted || !sessions.has(s.id)) return;
    s.job = { status: "running", stage, done: percent, total: 100 };
    save(s);
  };
  const promise = (async () => {
    let file = "";
    try {
      file = await download(link.url, dir(s.id), signal, progress("fetch"));
      const from = path.join(dir(s.id), file);
      await attachAudio(
        s,
        {
          name: link.title,
          ext: path.extname(file).toLowerCase() || ".audio",
          sha256: await hashFile(from),
          place: (to) => fs.renameSync(from, to),
          untimed: true,
        },
        undefined,
        signal,
      );
      signal.throwIfAborted();
    } catch (e) {
      if (file) fs.rmSync(path.join(dir(s.id), file), { force: true });
      jobs.delete(s.id);
      if (sessions.has(s.id)) {
        s.job = {
          status: signal.aborted ? "cancelled" : "error",
          stage: "fetch",
          done: 0,
          total: 0,
          error: signal.aborted
            ? "The download was stopped."
            : e instanceof Error && "status" in e
              ? e.message
              : explain(""),
        };
        save(s);
      }
      return;
    }
    // The recording is in. Slides and captions are extras: if either
    // fails, the notes are still written from the sound alone.
    try {
      if (body.slides && video) {
        progress("slides")(0);
        await linkSlides(s, link.url, signal, progress("slides"));
      }
      if (body.captions && subtitles && !s.transcript.length) {
        const vtt = await captions(link.url, dir(s.id), subtitles, signal);
        const lines = vtt ? captionSegments(vtt, s.audio!.duration) : [];
        // A handful of lines for a whole talk is not a transcript.
        if (lines.length >= Math.max(3, s.audio!.duration / 120)) {
          s.transcript = lines;
          s.windows = [{ start: 0, end: s.audio!.duration, done: true }];
          s.link = { ...link, captions: subtitles.kind };
          s.evidenceRevision++;
          save(s);
        }
      }
      signal.throwIfAborted();
    } catch {
      if (signal.aborted) {
        jobs.delete(s.id);
        if (sessions.has(s.id)) {
          s.job = {
            status: "cancelled",
            stage: "slides",
            done: 0,
            total: 0,
            error: "Stopped. The recording is in; weave when you are ready.",
          };
          save(s);
        }
        return;
      }
    }
    jobs.delete(s.id);
    // The notes are what was asked for: carry straight on, with no moment
    // in between where the notebook looks finished.
    try {
      if (!process.env.OPENAI_API_KEY) throw new Error("no key");
      startWeave(s);
    } catch {
      s.job = { status: "idle", stage: "", done: 0, total: 0 };
      save(s);
    }
  })();
  jobs.set(s.id, { controller, promise });
  res.status(202).json(s);
});

/**
 * Download the picture, keep a frame for each slide at the second it came
 * on screen, and throw the video away.
 */
async function linkSlides(
  s: Session,
  url: string,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
) {
  const folder = dir(s.id);
  let video = "";
  const frames: string[] = [];
  try {
    // The download is most of the wait; finding the slides is the rest.
    video = await download(
      url,
      folder,
      signal,
      (percent) => onProgress(Math.round(percent * 0.8)),
      "video",
    );
    const found = await slideFrames(
      path.join(folder, video),
      folder,
      LIMITS.photos - s.photos.length,
      signal,
    );
    frames.push(...found.map((frame) => frame.file));
    onProgress(90);
    for (const frame of found) {
      signal.throwIfAborted();
      if (!sessions.has(s.id)) return;
      try {
        const photo = await importPhoto(s, {
          originalname: `Slide at ${clock(frame.at)}.jpg`,
          buffer: fs.readFileSync(frame.file),
        });
        photo.placement = {
          at: Math.min(s.audio!.duration, frame.at),
          source: "frame",
          reason: "",
        };
        s.photos.push(photo);
      } catch {
        /* Two identical frames: the first is enough. */
      }
    }
    if (found.length) {
      s.evidenceRevision++;
      save(s);
    }
  } catch (e) {
    if (signal.aborted) throw e;
    if (sessions.has(s.id)) {
      s.captureWarnings.push(
        "The slides couldn't be pulled from the video, so these notes come from the sound alone.",
      );
      save(s);
    }
  } finally {
    for (const file of frames) fs.rmSync(file, { force: true });
    if (video) fs.rmSync(path.join(folder, video), { force: true });
  }
}

/** Turn an empty notebook into a brief of this text, and write it if a key is set. */
function openBrief(s: Session, page: Awaited<ReturnType<typeof fetchPage>>) {
  s.brief = page;
  if (s.titleAuto && page.source.title) {
    s.title = page.source.title;
    s.titleAuto = false;
  }
  s.job = { status: "idle", stage: "", done: 0, total: 0 };
  save(s);
  if (process.env.OPENAI_API_KEY) startBrief(s);
}

/**
 * A brief from pasted text (for a page that can't be fetched), or, with no
 * text, write the brief this notebook already holds again.
 */
app.post("/api/sessions/:id/brief", (req, res) => {
  const s = session(req.params.id);
  idle(s);
  if (s.mode === "fixture") throw fail("The sample notebook is read-only.");
  const body = z
    .object({
      text: z.string().max(2_000_000).optional(),
      title: z.string().trim().max(200).optional(),
    })
    .parse(req.body ?? {});
  if (body.text !== undefined) {
    if (s.audio || s.brief || s.photos.length)
      throw fail("Start a new notebook for this text.");
    const text = body.text.replace(/\r/g, "").trim();
    if (text.length < 200)
      throw fail("That is too short to summarise. Paste the whole article.");
    openBrief(s, {
      source: {
        url: null,
        title: body.title || text.split("\n")[0].slice(0, 120),
        site: "Pasted text",
        author: "",
      },
      text: text.slice(0, PAGE_LIMITS.maxText),
      links: [],
    });
  } else {
    if (!s.brief) throw fail("This notebook has no page to summarise.");
    if (!process.env.OPENAI_API_KEY)
      throw fail(
        "No OpenAI key is set. Add OPENAI_API_KEY to .env and restart the app.",
      );
    startBrief(s);
  }
  res.status(202).json(s);
});

/**
 * A question while listening. Runs only when the attendee presses Ask: the
 * browser sends the recording so far, and the last few minutes of it are
 * transcribed and read. Nothing is saved to the notebook here; the question
 * and its answer travel with the recording when it is finished.
 */
app.post("/api/sessions/:id/ask", upload.single("audio"), async (req, res) => {
  const s = session(req.params.id);
  talk(s);
  if (s.mode === "fixture") throw fail("The sample notebook is read-only.");
  if (!process.env.OPENAI_API_KEY)
    throw fail(
      "Asking needs an OpenAI key. Add OPENAI_API_KEY to .env and restart the app.",
    );
  const meta = z
    .object({
      captureId: z.string().uuid(),
      elapsed: z.number().positive().max(LIMITS.audioSeconds),
      window: z.number().min(30).max(1800).nullable(),
      kind: askKind,
      question: z.string().trim().max(ASK_LIMITS.question).default(""),
      marks: marksSchema,
      typed: typedSchema,
    })
    .parse(JSON.parse(req.body?.meta || "null"));
  if (meta.kind === "ask" && !meta.question) throw fail("Type a question.");
  // Only an open recording can be asked about; a saved one has Weave.
  if (s.audio?.parts.some((p) => p.captureId === meta.captureId))
    throw fail("That recording is finished. Weave it to get the notes.");
  if (!req.file) throw fail("There is no recording yet to ask about.");
  const ext = path.extname(req.file.originalname).toLowerCase();
  if (!AUDIO_TYPES.includes(ext)) throw fail("That recording can't be read.");
  const file = path.join(dir(s.id), `ask-${randomUUID()}${ext}`);
  fs.writeFileSync(file, req.file.buffer, { mode: 0o600 });
  const controller = new AbortController();
  // The person closed the strip or the tab: stop paying for the answer.
  res.on("close", () => res.writableEnded || controller.abort());
  try {
    res.json(
      await ask({ ...meta, file, folder: dir(s.id) }, controller.signal),
    );
  } finally {
    fs.rmSync(file, { force: true });
  }
});

app.post(
  "/api/sessions/:id/photos",
  photoUpload.single("photo"),
  async (req, res) => {
    const s = session(req.params.id);
    idle(s);
    talk(s);
    if (s.photos.length >= LIMITS.photos)
      throw fail(`A notebook holds up to ${LIMITS.photos} photos.`);
    if (!req.file) throw fail("Choose a photo.");
    imports.add(s.id);
    try {
      const photo = await importPhoto(s, req.file);
      photo.placement = placePhoto(s, photo);
      s.photos.push(photo);
      s.evidenceRevision++;
      save(s);
      res.json(s);
    } finally {
      imports.delete(s.id);
    }
  },
);

function photo(s: Session, id: string) {
  const p = s.photos.find((v) => v.id === id);
  if (!p) throw fail("That photo is no longer in this notebook.", 404);
  return p;
}

app.patch("/api/sessions/:id/photos/:photoId", (req, res) => {
  const s = session(req.params.id);
  idle(s);
  const p = photo(s, req.params.photoId);
  const v = z
    .union([
      z.object({ reset: z.literal(true) }),
      z.object({
        at: z.number().nonnegative(),
        shiftAll: z.boolean().optional(),
      }),
    ])
    .parse(req.body);
  if (!s.audio) throw fail("Add a recording first.");
  if ("reset" in v) {
    p.placement = { at: null, source: "none", reason: "no-time" };
    p.placement = placePhoto(s, p);
  } else {
    if (v.at > s.audio.duration)
      throw fail("That moment is past the end of the recording.");
    if (!v.shiftAll) p.placement = { at: v.at, source: "manual", reason: "" };
    else {
      // "This photo was taken here": use it to correct the clocks for all.
      const instant = captureInstant(p, s.photoTimezone);
      if (instant === null)
        throw fail(
          "This photo has no capture time, so it can't be used to line up the others.",
        );
      const wall = wallAt(s.recordingSegments, v.at);
      if (wall !== null)
        s.deviceOffset = Math.round((wall - instant) / 100) / 10;
      else if (!s.recordingSegments.length) {
        s.recordingStart = new Date(
          instant + s.deviceOffset * 1000 - v.at * 1000,
        ).toISOString();
        s.startSource = "pin";
        s.recordingSegments = [
          wholeRecording(s.recordingStart, s.audio.duration),
        ];
      } else throw fail("That moment has no clock time to line up against.");
      if (p.placement.source === "manual")
        p.placement = { at: null, source: "none", reason: "no-time" };
      placePhotos(s);
    }
  }
  s.evidenceRevision++;
  save(s);
  res.json(s);
});

app.delete("/api/sessions/:id/photos/:photoId", (req, res) => {
  const s = session(req.params.id);
  idle(s);
  const p = photo(s, req.params.photoId);
  s.photos = s.photos.filter((v) => v !== p);
  for (const notes of [s.notes, s.previousNotes])
    for (const talk of notes?.talks || [])
      for (const block of talk.blocks)
        block.photoIds = block.photoIds.filter((id) => id !== p.id);
  for (const file of [p.original, p.display])
    fs.rmSync(path.join(dir(s.id), file), { force: true });
  s.evidenceRevision++;
  save(s);
  res.json(s);
});

app.patch("/api/sessions/:id/transcript/:segmentId", (req, res) => {
  const s = session(req.params.id);
  idle(s);
  const t = s.transcript.find((v) => v.id === req.params.segmentId);
  if (!t) throw fail("That line is no longer in the transcript.", 404);
  const { text } = z
    .object({ text: z.string().trim().min(1).max(20000) })
    .parse(req.body);
  if (text !== t.text) {
    t.text = text;
    t.edited = text !== t.rawText;
    s.evidenceRevision++;
    save(s);
  }
  res.json(s);
});

const lines = z.array(z.string().trim().max(4000)).max(100);
app.patch("/api/sessions/:id/talks/:talkId", (req, res) => {
  const s = session(req.params.id);
  idle(s);
  const talk = s.notes?.talks.find((t) => t.id === req.params.talkId);
  if (!talk) throw fail("That talk is no longer in these notes.", 404);
  const patch = z
    .object({
      title: z.string().trim().min(1).max(300).optional(),
      speaker: z.string().trim().max(200).optional(),
      summary: z.string().trim().max(8000).optional(),
      takeaways: lines.optional(),
      myNote: z.string().max(20000).optional(),
      blocks: z
        .array(
          z.object({
            id: z.string(),
            heading: z.string().trim().max(300),
            points: lines,
            slideNote: z.string().trim().max(8000),
          }),
        )
        .optional(),
    })
    .parse(req.body);
  const { myNote, blocks, ...generated } = patch;
  if (myNote !== undefined) talk.myNote = myNote;
  if (Object.keys(generated).length || blocks) talk.edited = true;
  Object.assign(talk, {
    ...generated,
    ...(generated.takeaways
      ? { takeaways: generated.takeaways.filter(Boolean) }
      : {}),
  });
  for (const edit of blocks || []) {
    const block = talk.blocks.find((b) => b.id === edit.id);
    if (!block) continue;
    block.heading = edit.heading;
    block.points = edit.points.filter(Boolean);
    block.slideNote = edit.slideNote;
  }
  save(s);
  res.json(s);
});

app.post("/api/sessions/:id/restore-notes", (req, res) => {
  const s = session(req.params.id);
  idle(s);
  if (!s.previousNotes)
    throw fail("There is no earlier version to bring back.");
  [s.notes, s.previousNotes] = [s.previousNotes, s.notes];
  save(s);
  res.json(s);
});

app.post("/api/sessions/:id/weave", (req, res) => {
  const s = session(req.params.id);
  idle(s);
  talk(s);
  startWeave(s);
  res.status(202).json(s);
});
app.post("/api/sessions/:id/cancel", async (req, res) => {
  const s = session(req.params.id);
  await cancelJob(s.id);
  res.json(s);
});
app.delete("/api/sessions/:id", async (req, res) => {
  const s = session(req.params.id);
  if (imports.has(s.id))
    throw fail("Still saving a file. Try again in a moment.", 409);
  await cancelJob(s.id);
  removeSession(s);
  res.status(204).end();
});

app.get("/api/sessions/:id/media/:filename", (req, res) => {
  const s = session(req.params.id);
  const allowed = [
    s.audio?.playback,
    ...(s.audio?.parts.flatMap((p) => [p.original, p.file]) || []),
    ...s.photos.flatMap((p) => [p.original, p.display]),
  ];
  if (!allowed.includes(req.params.filename)) return res.status(404).end();
  res.sendFile(path.join(dir(s.id), req.params.filename), {
    dotfiles: "allow",
  });
});

const filename = (s: Session, ext: string) =>
  `${
    s.title
      .normalize("NFKD")
      .replace(/[^\w\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 60) || "talkweave-notes"
  }.${ext}`;
app.get("/api/sessions/:id/export.html", (req, res) => {
  const s = session(req.params.id);
  const html = exportHtml(s);
  res.attachment(filename(s, "html")).type("html").send(html);
});
app.get("/api/sessions/:id/manifest.json", (req, res) => {
  const s = session(req.params.id);
  if (!s.notes) throw fail("Weave the notes first.");
  res.attachment(filename(s, "json")).json(manifest(s));
});
app.get("/api/sessions/:id/bundle.zip", (req, res) => {
  const s = session(req.params.id);
  const html = exportHtml(s, true);
  res.attachment(filename(s, "zip")).send(
    Buffer.from(
      zipSync(
        {
          "index.html": strToU8(html),
          "manifest.json": strToU8(JSON.stringify(manifest(s, true), null, 2)),
          [audioName(s)]: fs.readFileSync(
            path.join(dir(s.id), s.audio!.playback),
          ),
          "README.txt": strToU8(
            "Unzip this folder, then open index.html. The audio file must stay next to it. Photos are embedded in the page without location data; the original photo files are not included.\n",
          ),
        },
        { level: 0 },
      ),
    ),
  );
});

app.use("/api", (_req, res) =>
  res.status(404).json({ error: "API route not found." }),
);
app.use(
  (
    err: unknown,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    const status =
      typeof err === "object" && err && "status" in err
        ? Number(err.status)
        : 400;
    res.status(status >= 400 && status < 600 ? status : 400).json({
      error:
        err instanceof z.ZodError
          ? "That didn't look right. Check the values and try again."
          : err instanceof multer.MulterError
            ? "That file is too large. Recordings can be up to 400 MB and photos up to 40 MB."
            : safeError(err),
    });
  },
);

// Bind first: a second process must not start Vite or claim it is ready.
// HMR shares the HTTP listener, so no separate port can be orphaned.
let ready = false;
const server = createHttpServer((req, res) => {
  if (!ready) {
    res.writeHead(503, { "Retry-After": "1" });
    res.end("TalkWeave is starting. Retry shortly.");
    return;
  }
  app(req, res);
});
let vite: import("vite").ViteDevServer | undefined;
try {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  recoverOnStartup();
  if (process.env.NODE_ENV === "production") {
    app.use(express.static(path.resolve("dist")));
    app.get("/{*path}", (_req, res) =>
      res.sendFile(path.resolve("dist/index.html")),
    );
  } else {
    const { createServer } = await import("vite");
    vite = await createServer({
      server: { middlewareMode: true, hmr: { server } },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }
  ready = true;
  console.log(
    `TalkWeave is running at http://127.0.0.1:${port}${process.env.OPENAI_API_KEY ? "" : " (no OPENAI_API_KEY set: recording works, weaving needs a key)"}`,
  );
  // Recordings made before the timeline existed have no drawn waveform yet.
  void (async () => {
    for (const s of sessions.values())
      if (s.audio && !s.audio.peaks.length && sessions.has(s.id))
        try {
          s.audio.peaks = await peaks(path.join(dir(s.id), s.audio.playback));
          if (sessions.has(s.id)) save(s);
        } catch {
          /* The timeline simply stays flat. */
        }
  })();
  const shutdown = async () => {
    server.close();
    await Promise.all([...jobs.keys()].map(cancelJob));
    await vite?.close();
    server.closeAllConnections();
  };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
} catch (error) {
  await vite?.close();
  server.close();
  console.error(
    (error as NodeJS.ErrnoException).code === "EADDRINUSE"
      ? `TalkWeave could not start: port ${port} is already in use. Another copy is probably running; stop it (Ctrl+C in its terminal) and run npm run dev again.`
      : "TalkWeave could not start. Check the local port and build configuration.",
  );
  process.exitCode = 1;
}
