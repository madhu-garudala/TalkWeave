// A video's own captions, turned into the same timed transcript lines that
// transcription produces. Captions have no speakers and vary in quality.
import type { Segment } from "../shared/types.js";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};
const plain = (text: string) =>
  text
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x?[0-9a-f]+|\w+);/gi, (all, name: string) => {
      if (name[0] !== "#") return ENTITIES[name.toLowerCase()] ?? all;
      const code =
        name[1].toLowerCase() === "x"
          ? parseInt(name.slice(2), 16)
          : Number(name.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    })
    .replace(/\s+/g, " ")
    .trim();

const seconds = (stamp: string) => {
  const parts = stamp.replace(",", ".").split(":").map(Number);
  return parts.reduce((total, n) => total * 60 + n, 0);
};

type Line = { start: number; end: number; text: string };

/**
 * The spoken lines of a WebVTT file, in order. Automatic captions repeat
 * each line as the next one scrolls in underneath it; a line is kept once.
 */
export function captionLines(vtt: string): Line[] {
  const lines: Line[] = [];
  const stamp =
    /^((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{1,2}:\d{2}[.,]\d{3})/;
  for (const cue of vtt.replace(/\r/g, "").split(/\n{2,}/)) {
    const rows = cue.split("\n");
    const at = rows.findIndex((row) => stamp.test(row));
    if (at < 0) continue;
    const [, from, to] = stamp.exec(rows[at])!;
    const start = seconds(from);
    const end = Math.max(start, seconds(to));
    for (const row of rows.slice(at + 1)) {
      const text = plain(row);
      if (!text) continue;
      const last = lines.at(-1);
      if (last && last.text === text) {
        last.end = Math.max(last.end, end);
        continue;
      }
      // The same line still being typed out, word by word.
      if (last && text.startsWith(last.text + " ") && start - last.end < 1) {
        last.text = text;
        last.end = end;
        continue;
      }
      lines.push({ start, end, text });
    }
  }
  return lines;
}

/** Join caption lines into sentence-sized transcript lines within `duration`. */
export function captionSegments(vtt: string, duration: number): Segment[] {
  const out: Segment[] = [];
  let open: Line | null = null;
  const close = () => {
    if (!open) return;
    const text = open.text.trim();
    if (text && open.start < duration)
      out.push({
        id: `t-0-${out.length}`,
        start: open.start,
        end: Math.min(duration, Math.max(open.start, open.end)),
        text,
        rawText: text,
        speaker: "",
        edited: false,
      });
    open = null;
  };
  for (const line of captionLines(vtt)) {
    if (
      open &&
      (line.start - open.end > 2 ||
        line.end - open.start > 20 ||
        open.text.length + line.text.length > 240 ||
        (/[.?!…]["')\]]?$/.test(open.text) && open.text.length > 60))
    )
      close();
    if (!open) open = { ...line };
    else {
      open.text += " " + line.text;
      open.end = Math.max(open.end, line.end);
    }
  }
  close();
  return out;
}
