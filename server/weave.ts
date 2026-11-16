// The deterministic half of weaving: laying speech and photos out on one
// timeline for the model, and repairing whatever comes back so a talk never
// loses a photo, cites a moment outside itself, or carries an invented quote.
import type {
  Block,
  Notes,
  Photo,
  Segment,
  Session,
  Talk,
} from "../shared/types.js";

export type Window = { start: number; end: number; done: boolean };

/**
 * Cut [from, to) into windows no longer than `max`, preferring to cut in the
 * middle of a pause so no word is split between two transcription requests.
 */
export function planWindows(
  from: number,
  to: number,
  pauses: { start: number; end: number }[],
  max: number,
): Window[] {
  const windows: Window[] = [];
  let start = from;
  while (to - start > max) {
    const candidates = pauses
      .map((p) => ({ at: (p.start + p.end) / 2, length: p.end - p.start }))
      .filter((p) => p.at > start + max * 0.6 && p.at <= start + max);
    // The longest pause in the last 40% of the window is the safest cut.
    const cut = candidates.sort((a, b) => b.length - a.length)[0]?.at;
    const end = cut ?? start + max;
    windows.push({ start, end, done: false });
    start = end;
  }
  if (to - start > 0.05) windows.push({ start, end: to, done: false });
  return windows;
}

const clip = (text: string, max: number) =>
  text.length > max ? text.slice(0, max).trimEnd() + "…" : text;
const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Speech, photos, flagged moments and typed notes interleaved in time order. */
export function timelineText(
  s: Pick<Session, "transcript" | "photos" | "marks" | "typed" | "windows"> &
    Partial<Pick<Session, "asks">>,
  from: number,
  to: number,
  photoText = 240,
) {
  type Line = { at: number; order: number; text: string };
  const lines: Line[] = [];
  const last = to >= (s.transcript.at(-1)?.end ?? 0);
  const inside = (at: number) => at >= from && (at < to || (last && at <= to));
  for (const t of s.transcript)
    if (inside(t.start))
      lines.push({
        at: t.start,
        order: 2,
        text: `[${Math.floor(t.start)}s]${t.speaker ? ` (${t.speaker})` : ""} ${oneLine(t.text)}`,
      });
  for (const w of s.windows.slice(1))
    if (inside(w.start) && w.start > from)
      lines.push({
        at: w.start,
        order: 0,
        text: "--- speaker tags restart here ---",
      });
  for (const p of s.photos)
    if (p.placement.at !== null && inside(p.placement.at))
      lines.push({
        at: p.placement.at,
        order: 1,
        text:
          `[${Math.floor(p.placement.at)}s] PHOTO ${p.id} ${p.placement.source === "frame" ? "came on screen" : "taken"} here.` +
          (p.analysis
            ? ` Slide: "${clip(oneLine(p.analysis.title || p.analysis.description), 120)}"` +
              (p.analysis.text
                ? ` Text: "${clip(oneLine(p.analysis.text), photoText)}"`
                : "")
            : ""),
      });
  for (const mark of s.marks)
    if (inside(mark))
      lines.push({
        at: mark,
        order: 1,
        text: `[${Math.floor(mark)}s] FLAG the attendee marked this moment as important.`,
      });
  for (const note of s.typed)
    if (inside(note.at))
      lines.push({
        at: note.at,
        order: 1,
        text: `[${Math.floor(note.at)}s] NOTE the attendee typed here: "${clip(oneLine(note.text), 300)}"`,
      });
  // A question the attendee had mid-talk points at what puzzled them. The
  // answer they were given is not evidence and is left out.
  for (const ask of s.asks || [])
    if (ask.kind === "ask" && ask.question && inside(ask.at))
      lines.push({
        at: ask.at,
        order: 1,
        text: `[${Math.floor(ask.at)}s] NOTE the attendee wondered here: "${clip(oneLine(ask.question), 300)}"`,
      });
  return lines
    .sort((a, b) => a.at - b.at || a.order - b.order)
    .map((l) => l.text)
    .join("\n");
}

/** Stretches between talks shorter than this are folded into a neighbour. */
export const SHORT_INTERLUDE_SECONDS = 30;

export type OutlinePart = {
  kind: "talk" | "other";
  title: string;
  speaker: string;
  start: number;
  end: number;
};

/**
 * Make the model's outline tile the whole recording: in order, no overlaps,
 * no holes. Anything it left uncovered becomes its own part rather than
 * vanishing, and a stretch with photos in it always gets notes.
 */
export function normalizeOutline(
  parts: OutlinePart[],
  duration: number,
  photos: Photo[],
): OutlinePart[] {
  const sorted = parts
    .map((p) => ({
      ...p,
      title: oneLine(p.title),
      speaker: oneLine(p.speaker),
      start: Math.min(duration, Math.max(0, p.start)),
      end: Math.min(duration, Math.max(0, p.end)),
    }))
    .filter((p) => Number.isFinite(p.start) && Number.isFinite(p.end))
    .sort((a, b) => a.start - b.start);
  const tiled: OutlinePart[] = [];
  let cursor = 0;
  for (const part of sorted) {
    const start = Math.max(part.start, cursor);
    if (part.end - start < 1) continue;
    // A hole longer than a breath is real content the outline skipped.
    if (start - cursor > 15)
      tiled.push({
        kind: "other",
        title: "",
        speaker: "",
        start: cursor,
        end: start,
      });
    else if (tiled.length) tiled[tiled.length - 1].end = start;
    tiled.push({ ...part, start: tiled.length ? start : 0 });
    cursor = part.end;
  }
  if (!tiled.length)
    return [{ kind: "talk", title: "", speaker: "", start: 0, end: duration }];
  if (duration - cursor > 15)
    tiled.push({
      kind: "other",
      title: "",
      speaker: "",
      start: cursor,
      end: duration,
    });
  else tiled[tiled.length - 1].end = duration;
  // Merge neighbouring non-talk stretches, then promote any the attendee
  // thought worth photographing.
  const merged: OutlinePart[] = [];
  for (const part of tiled) {
    const previous = merged.at(-1);
    if (previous && previous.kind === "other" && part.kind === "other")
      previous.end = part.end;
    else merged.push(part);
  }
  for (const [i, part] of merged.entries())
    if (
      part.kind === "other" &&
      photosIn(photos, part, i === merged.length - 1).length
    )
      part.kind = "talk";
  // A few seconds of handover is not worth its own entry: it joins the talk
  // it introduces, or the one before it at the very end.
  const out: OutlinePart[] = [];
  let carry: number | null = null;
  for (const part of merged) {
    if (
      part.kind === "other" &&
      part.end - part.start < SHORT_INTERLUDE_SECONDS &&
      merged.some((p) => p.kind === "talk")
    ) {
      carry ??= part.start;
      continue;
    }
    out.push(carry === null ? part : { ...part, start: carry });
    carry = null;
  }
  if (carry !== null) out[out.length - 1].end = duration;
  return out;
}

/** Photos whose moment falls inside a part. The last part owns its end. */
export function photosIn(
  photos: Photo[],
  part: { start: number; end: number },
  last: boolean,
) {
  return photos
    .filter(
      (p) =>
        p.placement.at !== null &&
        p.placement.at >= part.start &&
        (p.placement.at < part.end || (last && p.placement.at <= part.end)),
    )
    .sort((a, b) => a.placement.at! - b.placement.at!);
}

const STOP = new Set(
  "the and for that this with from have has had are was were you your our not but can will its they them their what when which who how why all any into out about over more most than then there here also just only very one two each every per use used using".split(
    " ",
  ),
);
/** The distinct content words of a text, crudely stemmed. */
function contentWords(text: string) {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length >= 3 && !STOP.has(w))
      .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w)),
  );
}

/**
 * Where in the recording is this slide being talked about? Used for photos
 * with no usable timestamp when the model did not place them. Looks for the
 * stretch of speech sharing the most of the slide's rarer words, and answers
 * only when the overlap is substantial; otherwise null.
 */
export function matchByContent(
  photo: Photo,
  transcript: Segment[],
  span = 25,
): number | null {
  const slide = contentWords(
    `${photo.analysis?.title ?? ""} ${photo.analysis?.text ?? ""}`,
  );
  const said = transcript.map((t) => contentWords(t.text));
  // A word spoken all through the recording says little about where.
  const weight = new Map<string, number>();
  for (const word of slide) {
    const n = said.filter((words) => words.has(word)).length;
    if (n) weight.set(word, Math.log(1 + transcript.length / n));
  }
  if (weight.size < 3) return null;
  let best = { score: 0, hits: 0, at: 0 };
  for (let i = 0; i < transcript.length; i++) {
    const seen = new Set<string>();
    let first = -1;
    for (
      let j = i;
      j < transcript.length && transcript[j].start < transcript[i].start + span;
      j++
    )
      for (const word of said[j])
        if (weight.has(word)) {
          if (first < 0) first = j;
          seen.add(word);
        }
    const score = [...seen].reduce((sum, word) => sum + weight.get(word)!, 0);
    if (score > best.score)
      best = { score, hits: seen.size, at: transcript[first].start };
  }
  return best.hits >= 3 && best.hits >= weight.size * 0.4 ? best.at : null;
}

export const squash = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export type DraftTalk = {
  title: string;
  speaker: string;
  summary: string;
  blocks: {
    heading: string;
    start: number;
    end: number;
    points: string[];
    photoIds: string[];
    slideNote: string;
    quote: string;
  }[];
  takeaways: string[];
  mentions: { name: string; detail: string }[];
};

/** True when a note is little more than the slide's own text read back. */
function copiesSlide(note: string, photo: Photo) {
  const noted = [...contentWords(note)];
  const shown = contentWords(
    `${photo.analysis?.title ?? ""} ${photo.analysis?.text ?? ""}`,
  );
  if (!noted.length || !shown.size) return false;
  const copied = noted.filter((word) => shown.has(word)).length;
  return copied >= noted.length * 0.85 && copied >= shown.size * 0.6;
}

/** Turn one model draft into a talk that is safe to show and export. */
export function normalizeTalk(
  draft: DraftTalk,
  part: OutlinePart,
  index: number,
  photos: Photo[],
  transcript: Segment[],
): Talk {
  const id = `talk-${index + 1}`;
  const allowed = new Map(photos.map((p) => [p.id, p]));
  const used = new Set<string>();
  const spoken = squash(
    transcript
      .filter((t) => t.end > part.start && t.start < part.end)
      .map((t) => t.text)
      .join(" "),
  );
  const clamp = (n: number) =>
    Math.min(
      part.end,
      Math.max(part.start, Number.isFinite(n) ? n : part.start),
    );
  const blocks: Block[] = draft.blocks
    .map((b) => {
      const start = clamp(b.start);
      // Transcript lines often end mid-sentence; don't leave a dangling comma.
      const quote = oneLine(b.quote)
        .replace(/^["“”']+|["“”']+$/g, "")
        .replace(/[\s,;:]+$/, "");
      return {
        id: "",
        heading: oneLine(b.heading),
        start,
        end: Math.max(start, clamp(b.end)),
        points: b.points.map(oneLine).filter(Boolean),
        photoIds: b.photoIds.filter((photo) => {
          if (!allowed.has(photo) || used.has(photo)) return false;
          used.add(photo);
          return true;
        }),
        slideNote: oneLine(b.slideNote),
        // A quote is only a quote if those words are in the transcript.
        quote: quote.length > 8 && spoken.includes(squash(quote)) ? quote : "",
      };
    })
    // A note about a slide only makes sense next to that slide, and one that
    // merely copies out the slide adds nothing to the photo beside it.
    .map((b) =>
      b.photoIds.length &&
      !b.photoIds.some((id) => copiesSlide(b.slideNote, allowed.get(id)!))
        ? b
        : { ...b, slideNote: "" },
    )
    .filter((b) => b.points.length || b.photoIds.length)
    .sort((a, b) => a.start - b.start);
  // Every photo the attendee took during this talk appears in its notes,
  // whether or not the model remembered to place it.
  for (const photo of photos) {
    if (used.has(photo.id)) continue;
    const at = photo.placement.at!;
    let home = blocks.find((b) => at >= b.start && at <= b.end);
    if (!home)
      home = blocks
        .slice()
        .sort(
          (a, b) =>
            Math.min(Math.abs(a.start - at), Math.abs(a.end - at)) -
            Math.min(Math.abs(b.start - at), Math.abs(b.end - at)),
        )[0];
    if (!home) {
      home = {
        id: "",
        heading: photo.analysis?.title || "Photo",
        start: clamp(at),
        end: clamp(at),
        points: [],
        photoIds: [],
        slideNote: photo.analysis?.description || "",
        quote: "",
      };
      blocks.push(home);
    }
    home.photoIds.push(photo.id);
  }
  for (const block of blocks)
    block.photoIds.sort(
      (a, b) => allowed.get(a)!.placement.at! - allowed.get(b)!.placement.at!,
    );
  blocks.sort((a, b) => a.start - b.start);
  blocks.forEach((b, i) => (b.id = `${id}-b${i + 1}`));
  return {
    id,
    kind: "talk",
    title: oneLine(draft.title) || part.title || `Talk ${index + 1}`,
    speaker: oneLine(draft.speaker) || part.speaker,
    start: part.start,
    end: part.end,
    summary: draft.summary.trim(),
    blocks,
    takeaways: draft.takeaways.map(oneLine).filter(Boolean),
    mentions: draft.mentions
      .map((m) => ({ name: oneLine(m.name), detail: oneLine(m.detail) }))
      .filter((m) => m.name),
    myNote: "",
    edited: false,
  };
}

/** Personal notes follow the talk they overlap most in a fresh weave. */
export function carryMyNotes(previous: Notes | undefined, talks: Talk[]) {
  for (const old of previous?.talks || []) {
    if (!old.myNote.trim()) continue;
    const overlap = (t: Talk) =>
      Math.min(t.end, old.end) - Math.max(t.start, old.start);
    const target =
      talks
        .filter((t) => t.kind === "talk")
        .sort((a, b) => overlap(b) - overlap(a))[0] || talks[0];
    if (!target) continue;
    target.kind = "talk";
    target.myNote = [target.myNote, old.myNote].filter(Boolean).join("\n\n");
  }
}

/** Reject notes that reference anything this session does not contain. */
export function validateNotes(s: Session, notes: Notes) {
  const photoIds = new Set(s.photos.map((p) => p.id));
  const ids = new Set<string>();
  for (const talk of notes.talks) {
    if (!/^[a-zA-Z0-9_-]+$/.test(talk.id) || ids.has(talk.id))
      throw new Error("Notes contain an invalid or repeated talk.");
    ids.add(talk.id);
    for (const block of talk.blocks) {
      if (!/^[a-zA-Z0-9_-]+$/.test(block.id) || ids.has(block.id))
        throw new Error("Notes contain an invalid or repeated section.");
      ids.add(block.id);
      if (block.photoIds.some((id) => !photoIds.has(id)))
        throw new Error("Notes point at a photo that is no longer here.");
    }
  }
}
