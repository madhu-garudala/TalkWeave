import type { Talk, TypedNote } from "./types.js";

export const TYPED_LIMITS = { lines: 2000, characters: 1000 };

/**
 * The notepad is one plain text box. Each line remembers the moment it was
 * first written, so after an edit the lines that did not change keep their
 * time and anything newly written gets `now`.
 */
export function stampLines(
  oldLines: string[],
  oldStamps: (number | null)[],
  newLines: string[],
  now: number,
): (number | null)[] {
  let head = 0;
  while (
    head < oldLines.length &&
    head < newLines.length &&
    oldLines[head] === newLines[head]
  )
    head++;
  let tail = 0;
  while (
    tail < oldLines.length - head &&
    tail < newLines.length - head &&
    oldLines[oldLines.length - 1 - tail] ===
      newLines[newLines.length - 1 - tail]
  )
    tail++;
  return newLines.map((line, i) => {
    if (i < head) return oldStamps[i];
    if (i >= newLines.length - tail)
      return oldStamps[oldLines.length - (newLines.length - i)];
    if (!line.trim()) return null;
    // A line being edited in place keeps the time it was begun.
    const was = i < oldLines.length - tail ? oldStamps[i] : null;
    return was ?? now;
  });
}

/** The written lines with their times, ready to save. */
export function typedNotes(
  lines: string[],
  stamps: (number | null)[],
): TypedNote[] {
  const out: TypedNote[] = [];
  lines.forEach((line, i) => {
    const text = line.trim().slice(0, TYPED_LIMITS.characters);
    if (text && out.length < TYPED_LIMITS.lines)
      out.push({ at: stamps[i] ?? 0, text });
  });
  return out;
}

/**
 * Which talk each typed line belongs with: the talk it was written during,
 * or, for a line written in a break, the talk that follows (else the one before).
 */
export const typedByTalk = (talks: Talk[], typed: TypedNote[]) =>
  byTalk(talks, typed);

/** The same rule for anything the attendee left at a moment of the recording. */
export function byTalk<T extends { at: number }>(talks: Talk[], typed: T[]) {
  const real = talks.filter((t) => t.kind === "talk");
  const out = new Map<string, T[]>();
  for (const note of [...typed].sort((a, b) => a.at - b.at)) {
    const home =
      real.find((t) => note.at >= t.start && note.at < t.end) ||
      real.find((t) => t.start > note.at) ||
      real.at(-1);
    if (home) out.set(home.id, [...(out.get(home.id) || []), note]);
  }
  return out;
}
