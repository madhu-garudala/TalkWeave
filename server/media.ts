import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import sharp from "sharp";
import exifr from "exifr";
import type { Photo, Session } from "../shared/types.js";
import { LIMITS } from "../shared/types.js";
import { dir } from "./store.js";

const exec = promisify(execFile);
export const hash = (buffer: Buffer) =>
  createHash("sha256").update(buffer).digest("hex");

/** The same digest for a file too large to hold in memory. */
export const hashFile = (file: string) =>
  new Promise<string>((resolve, reject) => {
    const digest = createHash("sha256");
    fs.createReadStream(file)
      .on("data", (chunk) => digest.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(digest.digest("hex")));
  });

export const hasFFmpeg = async () => {
  try {
    await exec("ffmpeg", ["-version"]);
    await exec("ffprobe", ["-version"]);
    return true;
  } catch {
    return false;
  }
};

/** Decoded length, plus the start time the recorder embedded, if it did. */
export async function probe(
  file: string,
): Promise<{ duration: number | null; createdAt: string | null }> {
  let out;
  try {
    out = await exec(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration:format_tags=creation_time",
        "-of",
        "json",
        file,
      ],
      { timeout: 30000, maxBuffer: 1024 * 1024 },
    );
  } catch {
    throw new Error(
      "That file could not be read as audio. Check that ffmpeg is installed and the file is a real recording.",
    );
  }
  const format = JSON.parse(out.stdout).format || {};
  const n = Number(format.duration);
  const created = Date.parse(format.tags?.creation_time || "");
  return {
    duration: Number.isFinite(n) && n > 0 ? n : null,
    // Phone recorders stamp the container when recording begins. Epoch-zero
    // style placeholders are not a real time.
    createdAt:
      Number.isFinite(created) && created > Date.parse("2005-01-01")
        ? new Date(created).toISOString()
        : null,
  };
}

export async function duration(file: string) {
  const { duration: n } = await probe(file);
  if (n === null) throw new Error("The audio has no measurable length.");
  return n;
}

const speech = [
  "-vn",
  "-ac",
  "1",
  "-ar",
  "16000",
  "-c:a",
  "libmp3lame",
  "-b:a",
  "64k",
];

/** Normalise to mono 16 kHz MP3, optionally cutting out [start, start+length). */
export async function convertAudio(
  input: string,
  output: string,
  signal?: AbortSignal,
  start?: number,
  length?: number,
) {
  await exec(
    "ffmpeg",
    [
      "-v",
      "error",
      "-nostdin",
      "-y",
      ...(start === undefined ? [] : ["-ss", String(start)]),
      "-i",
      input,
      ...(length === undefined ? [] : ["-t", String(length)]),
      ...speech,
      output,
    ],
    { signal, timeout: 600000, maxBuffer: 1024 * 1024 },
  );
}

/** Join already-normalised parts into one continuous playback file. */
export async function joinAudio(inputs: string[], output: string) {
  await exec(
    "ffmpeg",
    [
      "-v",
      "error",
      "-nostdin",
      "-y",
      ...inputs.flatMap((file) => ["-i", file]),
      "-filter_complex",
      inputs.map((_, i) => `[${i}:a]`).join("") +
        `concat=n=${inputs.length}:v=0:a=1[out]`,
      "-map",
      "[out]",
      ...speech,
      output,
    ],
    { timeout: 600000, maxBuffer: 1024 * 1024 },
  );
}

/** Pauses in speech, used to cut transcription windows between words. */
export async function silences(
  file: string,
  signal?: AbortSignal,
): Promise<{ start: number; end: number }[]> {
  const { stderr } = await exec(
    "ffmpeg",
    [
      "-hide_banner",
      "-nostats",
      "-nostdin",
      "-i",
      file,
      "-af",
      "silencedetect=noise=-32dB:d=0.35",
      "-f",
      "null",
      "-",
    ],
    { signal, timeout: 600000, maxBuffer: 64 * 1024 * 1024 },
  );
  const found: { start: number; end: number }[] = [];
  let open: number | null = null;
  for (const line of stderr.split("\n")) {
    const start = line.match(/silence_start: (-?[\d.]+)/);
    const end = line.match(/silence_end: (-?[\d.]+)/);
    if (start) open = Math.max(0, Number(start[1]));
    if (end && open !== null) {
      found.push({ start: open, end: Number(end[1]) });
      open = null;
    }
  }
  return found;
}

/** A loudness envelope (0–100 per bucket) for drawing the recording. */
export function peaks(file: string, buckets = 600): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const rate = 2000;
    const child = spawn(
      "ffmpeg",
      [
        "-v",
        "error",
        "-nostdin",
        "-i",
        file,
        "-ac",
        "1",
        "-ar",
        String(rate),
        "-f",
        "s16le",
        "-",
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error("Could not read the audio."));
      const pcm = Buffer.concat(chunks);
      const samples = Math.floor(pcm.length / 2);
      const per = Math.max(1, Math.ceil(samples / buckets));
      const out: number[] = [];
      for (let b = 0; b * per < samples; b++) {
        let sum = 0;
        const end = Math.min(samples, (b + 1) * per);
        for (let i = b * per; i < end; i++) {
          const v = pcm.readInt16LE(i * 2);
          sum += v * v;
        }
        out.push(Math.sqrt(sum / (end - b * per)));
      }
      // Scale against the loudest stretch, but never amplify a silent file.
      const top = Math.max(600, ...out);
      resolve(out.map((v) => Math.round(Math.sqrt(v / top) * 100)));
    });
  });
}

const HEIC_BRANDS = [
  "heic",
  "heix",
  "hevc",
  "hevx",
  "heim",
  "heis",
  "mif1",
  "msf1",
];
export const isHeic = (buffer: Buffer) =>
  buffer.length > 12 &&
  buffer.toString("latin1", 4, 8) === "ftyp" &&
  HEIC_BRANDS.includes(buffer.toString("latin1", 8, 12));

/**
 * iPhones shoot HEIC, which the bundled image library cannot decode. macOS
 * ships a converter (sips); elsewhere fall back to ffmpeg's HEVC decoder.
 */
async function heicToJpeg(buffer: Buffer): Promise<Buffer> {
  const stem = path.join(os.tmpdir(), `talkweave-${randomUUID()}`);
  const input = `${stem}.heic`;
  const output = `${stem}.jpg`;
  fs.writeFileSync(input, buffer, { mode: 0o600 });
  try {
    try {
      if (process.platform !== "darwin") throw new Error("no sips");
      await exec(
        "sips",
        [
          "-s",
          "format",
          "jpeg",
          "-s",
          "formatOptions",
          "92",
          input,
          "--out",
          output,
        ],
        { timeout: 60000 },
      );
    } catch {
      await exec(
        "ffmpeg",
        [
          "-v",
          "error",
          "-nostdin",
          "-y",
          "-i",
          input,
          "-frames:v",
          "1",
          "-q:v",
          "2",
          output,
        ],
        { timeout: 60000 },
      );
    }
    return fs.readFileSync(output);
  } catch {
    throw new Error(
      "This HEIC photo could not be converted on this computer. Export it as JPEG and add it again.",
    );
  } finally {
    for (const file of [input, output])
      if (fs.existsSync(file)) fs.unlinkSync(file);
  }
}

export async function importPhoto(
  s: Session,
  file: { originalname: string; buffer: Buffer },
): Promise<Photo> {
  const digest = hash(file.buffer);
  if (s.photos.some((p) => p.sha256 === digest))
    throw new Error("Already added.");
  const heic = isHeic(file.buffer);
  const pixels = heic ? await heicToJpeg(file.buffer) : file.buffer;
  const metadata = await sharp(pixels, { limitInputPixels: 80_000_000 })
    .metadata()
    .catch(() => {
      throw new Error("Not a readable image. Use JPEG, PNG, or HEIC photos.");
    });
  if (!["jpeg", "png"].includes(metadata.format!))
    throw new Error("Use JPEG, PNG, or HEIC photos.");
  const id = "p-" + randomUUID();
  const original = `${id}.${heic ? "heic" : metadata.format === "jpeg" ? "jpg" : "png"}`;
  const display = `${id}-display.jpg`;
  // Read the camera's own timestamp from the original bytes. Upload and file
  // modification times say when a file moved, not when the slide was on screen.
  const exif = await exifr
    .parse(file.buffer, {
      pick: [
        "DateTimeOriginal",
        "OffsetTimeOriginal",
        "CreateDate",
        "OffsetTime",
      ],
      reviveValues: false,
      translateValues: false,
    })
    .catch(() => null);
  const raw = exif?.DateTimeOriginal ?? exif?.CreateDate;
  const captureTime =
    typeof raw === "string" &&
    /^\d{4}:\d{2}:\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(raw)
      ? raw.slice(0, 19).replace(/^(\d{4}):(\d{2}):(\d{2})[ T]/, "$1-$2-$3T")
      : null;
  const offset = exif?.OffsetTimeOriginal ?? exif?.OffsetTime;
  fs.writeFileSync(path.join(dir(s.id), original), file.buffer, {
    mode: 0o600,
  });
  try {
    // Auto-orient, shrink, and re-encode: the display copy carries no EXIF/GPS.
    await sharp(pixels)
      .rotate()
      .resize({
        width: 1800,
        height: 1800,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: 85 })
      .toFile(path.join(dir(s.id), display));
  } catch (e) {
    fs.unlinkSync(path.join(dir(s.id), original));
    throw e;
  }
  return {
    id,
    name: path.basename(file.originalname),
    original,
    display,
    sha256: digest,
    captureTime,
    captureOffset:
      typeof offset === "string" && /^[+-]\d{2}:\d{2}$/.test(offset)
        ? offset
        : null,
    placement: { at: null, source: "none", reason: "no-time" },
  };
}

export const MAX_AUDIO_SECONDS = LIMITS.audioSeconds;
