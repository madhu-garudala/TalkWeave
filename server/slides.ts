// Slides from the video itself. A recorded talk usually shows its slides, so
// a frame is kept each time the picture changes and then holds still: that
// is what a slide looks like, and what a speaker on camera does not.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const exec = promisify(execFile);

/** The size the picture is compared at: small enough to ignore video noise. */
const W = 96;
const H = 54;
/** The picture is judged in a grid of cells, so *where* it changed is known. */
const COLS = 12;
const ROWS = 9;
const CELLS = COLS * ROWS;

export const SLIDE_RULES = {
  /** Share of the still part of the picture that must change to be a new slide. */
  changed: 0.05,
  /** Seconds a picture must hold still to be a slide rather than motion. */
  still: 4,
  /** Most frames taken from one video. */
  max: 40,
};

/** Which cells differ between two small grey pictures. */
export function changedCells(a: Uint8Array, b: Uint8Array): Uint8Array {
  const counts = new Uint8Array(CELLS);
  for (let y = 0; y < H; y++) {
    const row = Math.floor((y * ROWS) / H) * COLS;
    for (let x = 0; x < W; x++)
      if (Math.abs(a[y * W + x] - b[y * W + x]) > 24)
        counts[row + Math.floor((x * COLS) / W)]++;
  }
  // One stray pixel is compression; two in a cell is something drawn.
  return counts.map((n) => (n >= 2 ? 1 : 0));
}

/**
 * How much the picture changes at each second, counting only the parts of
 * it that are otherwise still. `cells[i]` says which cells changed between
 * second i-1 and second i. A corner that moves all the time is the speaker's
 * camera inset, not the slide, so it is left out; when most of the picture
 * is moving, the second counts as motion (1).
 */
export function slideChange(cells: Uint8Array[]): number[] {
  return cells.map((now, i) => {
    if (i === 0) return 1;
    let quiet = 0;
    let moved = 0;
    for (let c = 0; c < CELLS; c++) {
      let busy = 0;
      for (
        let j = Math.max(1, i - 5);
        j <= Math.min(cells.length - 1, i + 5);
        j++
      )
        if (j !== i) busy += cells[j][c];
      if (busy >= 5) continue;
      quiet++;
      moved += now[c];
    }
    return quiet < CELLS * 0.3 ? 1 : moved / quiet;
  });
}

export type SlidePick = {
  /** When the slide came on screen, in seconds. */
  at: number;
  /** A moment at which it is fully drawn. */
  grab: number;
  /** How long it stayed up. */
  held: number;
};

/**
 * `change[i]` is how much of the picture differs between second i-1 and
 * second i (0–1). Returns the moments a new still picture appears.
 */
export function pickSlides(change: number[], rules = SLIDE_RULES): SlidePick[] {
  const starts: { from: number; settled: number }[] = [];
  for (let i = 0; i < change.length; i++) {
    if (i > 0 && change[i] < rules.changed) continue;
    // A fade or a build-up changes the picture for several seconds running.
    let settled = i;
    while (settled + 1 < change.length && change[settled + 1] >= rules.changed)
      settled++;
    starts.push({ from: i, settled });
    i = settled;
  }
  const picks = starts
    .map(({ from, settled }, n) => {
      const until = starts[n + 1]?.from ?? change.length;
      return {
        at: Math.max(0, from - 0.5),
        // The last second it was up: a slide that builds is complete by then.
        grab: Math.max(settled, until - 1),
        held: until - settled,
      };
    })
    .filter((pick) => pick.held >= rules.still);
  if (picks.length <= rules.max) return picks;
  // Too many to read them all: slides stay up, camera cuts do not.
  const keep = new Set(
    [...picks].sort((a, b) => b.held - a.held).slice(0, rules.max),
  );
  return picks.filter((pick) => keep.has(pick));
}

/** How much of the picture changes from each second of the video to the next. */
export function changes(
  video: string,
  signal?: AbortSignal,
): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "ffmpeg",
      [
        "-v",
        "error",
        "-nostdin",
        "-i",
        video,
        "-an",
        "-vf",
        `fps=1,scale=${W}:${H},format=gray`,
        "-f",
        "rawvideo",
        "-",
      ],
      { signal, stdio: ["ignore", "pipe", "ignore"] },
    );
    const size = W * H;
    const cells: Uint8Array[] = [];
    let previous: Buffer | null = null;
    let pending: Buffer = Buffer.alloc(0);
    child.stdout.on("data", (chunk: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      while (pending.length >= size) {
        const frame = Buffer.from(pending.subarray(0, size));
        pending = pending.subarray(size);
        cells.push(
          previous ? changedCells(previous, frame) : new Uint8Array(CELLS),
        );
        previous = frame;
      }
    });
    child.on("error", reject);
    child.on("close", () =>
      signal?.aborted
        ? reject(signal.reason ?? new Error("Cancelled."))
        : // No picture at all (a podcast) simply has no slides.
          resolve(slideChange(cells)),
    );
  });
}

const tiny = (file: string) =>
  sharp(file).resize(W, H, { fit: "fill" }).greyscale().raw().toBuffer();

/**
 * Save one JPEG per slide into `folder`. Returns each file with the second
 * its slide came on screen. Frames are named so they cannot clash with
 * anything else in a notebook.
 */
export async function slideFrames(
  video: string,
  folder: string,
  max: number,
  signal?: AbortSignal,
): Promise<{ file: string; at: number }[]> {
  const picks = pickSlides(await changes(video, signal), {
    ...SLIDE_RULES,
    max: Math.min(SLIDE_RULES.max, max),
  });
  const out: { file: string; at: number }[] = [];
  let last: Buffer | null = null;
  for (const [i, pick] of picks.entries()) {
    signal?.throwIfAborted();
    const file = path.join(folder, `link-frame-${i}.jpg`);
    try {
      await exec(
        "ffmpeg",
        [
          "-v",
          "error",
          "-nostdin",
          "-y",
          "-ss",
          String(pick.grab),
          "-i",
          video,
          "-an",
          "-frames:v",
          "1",
          "-vf",
          "scale=-2:'min(1080,ih)'",
          "-q:v",
          "2",
          file,
        ],
        { signal, timeout: 60000, maxBuffer: 1024 * 1024 },
      );
      const small = await tiny(file);
      // The same slide again after a cut to the speaker and back.
      const same =
        last !== null &&
        changedCells(last, small).reduce((sum, v) => sum + v, 0) / CELLS <
          SLIDE_RULES.changed / 2;
      if (same) fs.rmSync(file, { force: true });
      else {
        last = small;
        out.push({ file, at: pick.at });
      }
    } catch (e) {
      fs.rmSync(file, { force: true });
      if (signal?.aborted) throw e;
      // One frame that will not decode is not worth losing the rest for.
    }
  }
  return out;
}
