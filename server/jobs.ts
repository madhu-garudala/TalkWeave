import path from "node:path";
import fs from "node:fs";
import { dir, save, sessions } from "./store.js";
import { convertAudio, silences } from "./media.js";
import * as openai from "./provider.js";
import { placePhoto } from "../shared/timeline.js";
import {
  carryMyNotes,
  matchByContent,
  normalizeOutline,
  normalizeTalk,
  photosIn,
  planWindows,
  validateNotes,
} from "./weave.js";
import type { Job, Session, Talk } from "../shared/types.js";

export const jobs = new Map<
  string,
  { controller: AbortController; promise: Promise<void> }
>();

export type PipelineProvider = {
  transcribe: typeof openai.transcribe;
  analyzePhoto: typeof openai.analyzePhoto;
  outline: typeof openai.outline;
  talkNotes: typeof openai.talkNotes;
  /** Longest stretch of audio sent in one transcription request. */
  window: number;
  model: string;
  /** Test doubles skip pause detection, which needs real audio. */
  pauses?: typeof silences;
};

const live = (): PipelineProvider => ({
  transcribe: openai.transcribe,
  analyzePhoto: openai.analyzePhoto,
  outline: openai.outline,
  talkNotes: openai.talkNotes,
  window: openai.timing().window,
  model: openai.notesModel(),
});

/** Run `work` over `items`, a few at a time, stopping at the first failure. */
async function pool<T>(
  items: T[],
  size: number,
  work: (item: T) => Promise<void>,
) {
  let next = 0;
  let failed: unknown;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (next < items.length && failed === undefined) {
        const item = items[next++];
        try {
          await work(item);
        } catch (e) {
          failed ??= e;
        }
      }
    }),
  );
  if (failed !== undefined) throw failed;
}

/**
 * Listen → read → weave. Every finished transcription window and photo is
 * saved as it lands, so a failure or a cancel never repeats paid work.
 */
export function startWeave(s: Session, provider?: PipelineProvider) {
  if (jobs.has(s.id)) throw new Error("This notebook is already being woven.");
  if (s.mode === "fixture")
    throw new Error(
      "The sample notebook is read-only. Start your own to weave.",
    );
  if (!s.audio) throw new Error("Add a recording first.");
  if (!provider && !process.env.OPENAI_API_KEY)
    throw new Error(
      "No OpenAI key is set. Add OPENAI_API_KEY to .env and restart the app.",
    );
  const p = provider ?? live();
  const controller = new AbortController();
  const { signal } = controller;
  const alive = () => {
    signal.throwIfAborted();
    if (!sessions.has(s.id)) throw new Error("Session deleted.");
  };
  const progress = (stage: Job["stage"], done: number, total: number) => {
    alive();
    s.job = { status: "running", stage, done, total };
    save(s);
  };
  s.job = { status: "running", stage: "transcribe", done: 0, total: 0 };
  save(s);
  const promise = (async () => {
    try {
      const audio = s.audio!;
      const playback = path.join(dir(s.id), audio.playback);

      // 1. Transcribe whatever audio has not been transcribed yet.
      const covered = s.windows.at(-1)?.end ?? 0;
      if (audio.duration - covered > 0.05) {
        const pauses = await (p.pauses ?? silences)(playback, signal);
        alive();
        s.windows.push(
          ...planWindows(covered, audio.duration, pauses, p.window),
        );
      }
      let done = s.windows.filter((w) => w.done).length;
      progress("transcribe", done, s.windows.length);
      await pool(
        s.windows.map((w, i) => ({ w, i })).filter(({ w }) => !w.done),
        3,
        async ({ w, i }) => {
          alive();
          const file = path.join(dir(s.id), `window-${i}.mp3`);
          try {
            await convertAudio(
              playback,
              file,
              signal,
              w.start,
              w.end - w.start,
            );
            alive();
            const result = await p.transcribe(file, i, w.start, w.end, signal);
            alive();
            s.transcript = s.transcript
              .filter((t) => !t.id.startsWith(`t-${i}-`))
              .concat(result)
              .sort((a, b) => a.start - b.start);
            w.done = true;
            s.evidenceRevision++;
            progress("transcribe", ++done, s.windows.length);
          } finally {
            if (fs.existsSync(file)) fs.unlinkSync(file);
          }
        },
      );

      // 2. Read each photo once.
      const unread = s.photos.filter((photo) => !photo.analysis);
      let read = s.photos.length - unread.length;
      progress("photos", read, s.photos.length);
      await pool(unread, 3, async (photo) => {
        alive();
        const analysis = await p.analyzePhoto(s, photo.id, signal);
        alive();
        if (!s.photos.includes(photo)) return;
        photo.analysis = analysis;
        s.evidenceRevision++;
        progress("photos", ++read, s.photos.length);
      });

      // A frame cut from a video with nothing legible on it is the speaker
      // or the room, not a slide: it would only clutter the notes.
      const blank = s.photos.filter(
        (photo) =>
          photo.placement.source === "frame" &&
          photo.analysis &&
          photo.analysis.text.trim().length < 12,
      );
      if (blank.length) {
        s.photos = s.photos.filter((photo) => !blank.includes(photo));
        for (const photo of blank)
          for (const file of [photo.original, photo.display])
            fs.rmSync(path.join(dir(s.id), file), { force: true });
        s.evidenceRevision++;
        save(s);
      }

      // 3. Find the talks. Photos without a usable clock time are matched by
      //    what they show, afresh on every weave.
      progress("outline", 0, 1);
      for (const photo of s.photos)
        if (photo.placement.source === "content") {
          photo.placement = { at: null, source: "none", reason: "no-time" };
          photo.placement = placePhoto(s, photo);
        }
      const raw = await p.outline(s, signal);
      alive();
      for (const guess of raw.untimed) {
        const photo = s.photos.find((v) => v.id === guess.photoId);
        if (
          photo &&
          photo.placement.at === null &&
          photo.placement.reason.startsWith("no-") &&
          guess.at >= 0 &&
          guess.at <= audio.duration
        )
          photo.placement = { at: guess.at, source: "content", reason: "" };
      }
      // The model sometimes leaves one out; fall back to shared wording.
      for (const photo of s.photos) {
        if (
          photo.placement.at !== null ||
          !photo.placement.reason.startsWith("no-")
        )
          continue;
        const at = matchByContent(photo, s.transcript);
        if (at !== null)
          photo.placement = { at, source: "content", reason: "" };
      }
      const parts = normalizeOutline(raw.parts, audio.duration, s.photos);

      // 4. Write each talk's notes with its own speech and slides in view.
      const talks: Talk[] = new Array(parts.length);
      const toWrite = parts
        .map((part, i) => ({ part, i }))
        .filter(({ part }) => part.kind === "talk");
      let written = 0;
      progress("notes", 0, toWrite.length);
      for (const [i, part] of parts.entries())
        if (part.kind === "other")
          talks[i] = {
            id: `talk-${i + 1}`,
            kind: "other",
            title: part.title || "Between talks",
            speaker: "",
            start: part.start,
            end: part.end,
            summary: "",
            blocks: [],
            takeaways: [],
            mentions: [],
            myNote: "",
            edited: false,
          };
      await pool(toWrite, 3, async ({ part, i }) => {
        alive();
        const photos = photosIn(s.photos, part, i === parts.length - 1);
        const draft = await p.talkNotes(s, part, photos, signal);
        alive();
        talks[i] = normalizeTalk(draft, part, i, photos, s.transcript);
        progress("notes", ++written, toWrite.length);
      });
      alive();
      carryMyNotes(s.notes, talks);
      const notes = {
        talks,
        generatedAt: new Date().toISOString(),
        evidenceRevision: s.evidenceRevision,
        model: p.model,
      };
      validateNotes(s, notes);
      if (s.notes) s.previousNotes = s.notes;
      s.notes = notes;
      if (s.titleAuto && raw.eventTitle.trim()) {
        s.title = raw.eventTitle.trim().slice(0, 200);
        s.titleAuto = false;
      }
      s.job = { status: "completed", stage: "", done: 0, total: 0 };
      save(s);
    } catch (e) {
      if (sessions.has(s.id)) {
        s.job = {
          ...s.job,
          status: signal.aborted ? "cancelled" : "error",
          error: openai.safeError(e),
        };
        save(s);
      }
    } finally {
      jobs.delete(s.id);
    }
  })();
  jobs.set(s.id, { controller, promise });
}

export async function cancelJob(id: string) {
  const job = jobs.get(id);
  if (job) {
    job.controller.abort();
    await job.promise;
  }
}
