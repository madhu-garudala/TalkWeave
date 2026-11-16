// Questions while listening. Nothing here runs unless the attendee presses
// Ask: only then is the recent stretch of the open recording transcribed,
// and only that stretch. What has been transcribed for one Ask is kept in
// memory so the next Ask in the same recording does not pay for it twice.
// It is never mixed into the notebook's transcript: Weave makes its own.
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { convertAudio } from "./media.js";
import * as openai from "./provider.js";
import { planWindows, timelineText } from "./weave.js";
import type { AskNote, AskReply, Segment, TypedNote } from "../shared/types.js";

export type Range = { start: number; end: number };

/** The parts of [from, to) not yet covered. Slivers are not worth a request. */
export function missing(covered: Range[], from: number, to: number): Range[] {
  const out: Range[] = [];
  let cursor = from;
  for (const range of [...covered].sort((a, b) => a.start - b.start)) {
    if (range.end <= cursor) continue;
    if (range.start >= to) break;
    if (range.start > cursor) out.push({ start: cursor, end: range.start });
    cursor = Math.max(cursor, range.end);
  }
  if (cursor < to) out.push({ start: cursor, end: to });
  return out.filter((range) => range.end - range.start >= 1.5);
}

/** Add a range to the covered set, joining neighbours. */
export function cover(covered: Range[], added: Range): Range[] {
  const out: Range[] = [];
  for (const range of [...covered, added].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    // A sliver left between two requests counts as heard.
    if (last && range.start <= last.end + 1.5)
      last.end = Math.max(last.end, range.end);
    else out.push({ ...range });
  }
  return out;
}

type Heard = { covered: Range[]; segments: Segment[]; requests: number };
const heard = new Map<string, Heard>();
const busy = new Set<string>();

/** Forget what was transcribed for a recording once it is saved or gone. */
export const forget = (captureId: string) => void heard.delete(captureId);

export type AskProvider = {
  transcribe: typeof openai.transcribe;
  askTalk: typeof openai.askTalk;
  /** Test doubles have no audio to cut. */
  cut?: typeof convertAudio;
};

export async function ask(
  input: {
    captureId: string;
    /** The recording so far, as the browser holds it. */
    file: string;
    folder: string;
    /** Seconds recorded so far. */
    elapsed: number;
    /** How far back to read, in seconds; null for everything so far. */
    window: number | null;
    kind: AskNote["kind"];
    question: string;
    typed: TypedNote[];
    marks: number[];
  },
  signal: AbortSignal,
  provider: AskProvider = openai,
): Promise<AskReply> {
  if (busy.has(input.captureId))
    throw Object.assign(new Error("Still answering the last one."), {
      status: 409,
    });
  busy.add(input.captureId);
  try {
    if (!heard.has(input.captureId)) {
      // One open recording at a time is the normal case; keep a few.
      if (heard.size >= 4) heard.delete(heard.keys().next().value!);
      heard.set(input.captureId, { covered: [], segments: [], requests: 0 });
    }
    const memory = heard.get(input.captureId)!;
    const to = input.elapsed;
    const from = input.window === null ? 0 : Math.max(0, to - input.window);
    for (const gap of missing(memory.covered, from, to))
      // Long stretches go in pieces a transcription request will accept.
      for (const piece of planWindows(gap.start, gap.end, [], 300)) {
        signal.throwIfAborted();
        const slice = path.join(input.folder, `ask-${randomUUID()}.mp3`);
        try {
          await (provider.cut ?? convertAudio)(
            input.file,
            slice,
            signal,
            piece.start,
            piece.end - piece.start,
          );
          const lines = await provider.transcribe(
            slice,
            memory.requests++,
            piece.start,
            piece.end,
            signal,
          );
          memory.segments = memory.segments
            .concat(
              // Speaker tags mean nothing across separate slices.
              lines.map((line) => ({
                ...line,
                id: `ask-${line.id}`,
                speaker: "",
              })),
            )
            .sort((a, b) => a.start - b.start);
          memory.covered = cover(memory.covered, piece);
        } finally {
          fs.rmSync(slice, { force: true });
        }
      }
    const recent = memory.segments.filter(
      (line) => line.end > from && line.start <= to,
    );
    const said = recent.length > 0;
    const timeline = timelineText(
      {
        transcript: recent,
        photos: [],
        marks: input.marks.filter((mark) => mark >= from),
        typed: input.typed.filter((note) => note.at >= from),
        windows: [],
      },
      // A line that began before the window and runs into it still counts.
      Math.min(from, recent[0]?.start ?? from),
      to + 1,
    );
    const lines = said
      ? (await provider.askTalk(input.kind, input.question, timeline, signal))
          .map((line) => line.replace(/\s+/g, " ").trim())
          .filter(Boolean)
          .slice(0, input.kind === "suggest" ? 4 : 1)
      : [];
    return {
      kind: input.kind,
      lines: lines.length
        ? lines
        : [
            "No speech could be made out in that stretch of the recording, so there is nothing to go on yet.",
          ],
      from,
      to,
    };
  } finally {
    busy.delete(input.captureId);
  }
}
