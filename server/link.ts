// Bringing in a talk from a web page (YouTube, Vimeo, a podcast episode, a
// conference recording…). The audio is fetched with yt-dlp, a separate
// program like FFmpeg, and then treated exactly like an imported recording.
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import { LIMITS, clock } from "../shared/types.js";
import type { Session } from "../shared/types.js";

const exec = promisify(execFile);

export const hasYtDlp = async () => {
  try {
    await exec("yt-dlp", ["--version"]);
    return true;
  } catch {
    return false;
  }
};

/** A message the attendee can act on. Never yt-dlp's own output. */
const problem = (message: string) =>
  Object.assign(new Error(message), { status: 400 });

/** Accept only an ordinary web address; nothing that could pass as an option or a file. */
export function parseLink(input: string): string {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    throw problem("That doesn't look like a web address.");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !url.hostname.includes(".") ||
    url.username ||
    url.password ||
    text.length > 2000 ||
    /\s/.test(text)
  )
    throw problem(
      "That doesn't look like a web address. Paste the link to the page the video or recording plays on.",
    );
  return url.href;
}

/** Turn yt-dlp's complaint into something worth reading. */
export function explain(output: string, missing = false): string {
  if (missing)
    return "Bringing in a link needs yt-dlp. Install it (for example `brew install yt-dlp`) and restart TalkWeave.";
  const text = output.toLowerCase();
  if (text.includes("unsupported url") || text.includes("no video formats"))
    return "No video or audio was found on that page. Paste the link to a page that plays one, such as a YouTube video, a podcast episode or a conference recording.";
  if (text.includes("live event") || text.includes("is live"))
    return "That is a live stream. It can be brought in once it has ended.";
  if (
    /private video|sign in|log in|login required|members[- ]only|age[- ]restricted|confirm your age|not a bot|cookies/.test(
      text,
    )
  )
    return "That page wants a sign-in before it will play (private, members-only or age-restricted), so it can't be fetched.";
  if (
    /video unavailable|has been removed|not available|does not exist/.test(text)
  )
    return "That video isn't available any more, or not in this country.";
  if (text.includes("file is larger than max-filesize"))
    return "That download is too large to bring in.";
  if (
    /unable to download webpage|getaddrinfo|name or service not known|nodename nor servname|timed out|connection refused|network is unreachable|http error 404/.test(
      text,
    )
  )
    return "Couldn't reach that page. Check the link and your connection.";
  if (/http error 40[13]|http error 429|too many requests/.test(text))
    return "The site refused the download. Try again later; if it keeps happening, update yt-dlp (`brew upgrade yt-dlp`).";
  return "That link couldn't be brought in. If it plays in your browser, updating yt-dlp (`brew upgrade yt-dlp`) often fixes it.";
}

/** `duration` is 0 when the page doesn't say. */
export type LinkInfo = NonNullable<Session["link"]> & {
  duration: number;
  /** There is a picture to pull slides from. */
  video: boolean;
  /** Captions the page offers in the talk's own language, if any. */
  subtitles: { kind: "manual" | "auto"; lang: string } | null;
};

/**
 * Which captions to use: ones a person wrote before automatic ones, and
 * always in the language the talk was given in, never a machine translation.
 */
export function pickCaptions(
  info: Record<string, unknown>,
): LinkInfo["subtitles"] {
  const keys = (value: unknown) =>
    value && typeof value === "object"
      ? Object.keys(value).filter((k) => /^[a-zA-Z]{2,3}(-[\w-]+)?$/.test(k))
      : [];
  const spoken =
    typeof info.language === "string" ? info.language.toLowerCase() : "";
  const manual = keys(info.subtitles);
  const auto = keys(info.automatic_captions);
  const find = (all: string[], want: string) =>
    all.find((k) => k.toLowerCase() === want) ||
    all.find((k) => k.toLowerCase().split("-")[0] === want.split("-")[0]);
  // Automatic lists carry a translation into every language; only the track
  // marked as the original is the talk as spoken.
  const originals = auto.filter((k) => k.toLowerCase().endsWith("-orig"));
  // When the site does not say what is spoken, one marked original settles
  // it. Otherwise it is unknown, and a guess would import a translation.
  const known =
    spoken ||
    (originals.length === 1
      ? originals[0].toLowerCase().replace(/-orig$/, "")
      : "");
  if (manual.length) {
    const lang = known
      ? find(manual, known)
      : manual.length === 1
        ? manual[0]
        : undefined;
    if (lang) return { kind: "manual", lang };
  }
  if (!known) return null;
  const original =
    originals.find((k) => k.toLowerCase() === `${known.split("-")[0]}-orig`) ||
    (spoken ? find(auto, spoken) : undefined);
  return original ? { kind: "auto", lang: original } : null;
}

const base = ["--ignore-config", "--no-playlist", "--no-warnings"];

/** Look at the page without downloading: is there one talk-sized recording on it? */
export async function inspect(
  url: string,
  signal?: AbortSignal,
): Promise<LinkInfo> {
  let stdout: string;
  try {
    ({ stdout } = await exec(
      "yt-dlp",
      [...base, "--skip-download", "--dump-single-json", "--", url],
      { signal, timeout: 90_000, maxBuffer: 64 * 1024 * 1024 },
    ));
  } catch (e) {
    if (signal?.aborted) throw e;
    const error = e as NodeJS.ErrnoException & { stderr?: string };
    throw Object.assign(
      problem(explain(error.stderr || "", error.code === "ENOENT")),
      // Nothing to play: the page may still be worth reading as an article.
      {
        noMedia: /unsupported url|no video formats/i.test(error.stderr || ""),
      },
    );
  }
  let info: Record<string, unknown>;
  try {
    info = JSON.parse(stdout);
  } catch {
    throw problem(explain(""));
  }
  if (!info || info._type === "playlist" || Array.isArray(info.entries))
    throw problem(
      "That link is a playlist or a channel. Paste the link to one video.",
    );
  if (info.is_live || info.live_status === "is_upcoming")
    throw problem(explain("is live"));
  // A direct link to a media file doesn't say how long it is; that is
  // checked once it has been downloaded.
  const duration = Number(info.duration) || 0;
  if (duration > LIMITS.audioSeconds)
    throw problem(
      `That recording is ${clock(duration)} long. A notebook holds up to ${LIMITS.audioSeconds / 3600} hours.`,
    );
  const text = (value: unknown, max: number) =>
    (typeof value === "string" ? value : "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  const has = (codec: unknown) => typeof codec === "string" && codec !== "none";
  const page = text(info.webpage_url, 2000);
  return {
    url: /^https?:\/\//.test(page) ? page : url,
    title: text(info.title, 200) || "Untitled recording",
    site:
      text(info.extractor_key, 40)
        .replace(/^Generic$/i, "")
        .replace(/^Youtube$/, "YouTube") ||
      new URL(url).hostname.replace(/^www\./, ""),
    author: text(info.channel || info.uploader || info.creator, 120),
    duration,
    // A direct link to a file says nothing about what is in it; unless it
    // is plainly sound, assume there may be a picture and look.
    video:
      has(info.vcodec) ||
      (Array.isArray(info.formats) &&
        info.formats.some((f) => has((f as { vcodec?: unknown })?.vcodec))) ||
      (info.vcodec == null &&
        !/^(mp3|m4a|m4b|wav|ogg|oga|opus|flac|aac|weba|wma|aiff?|caf)$/i.test(
          String(info.ext ?? ""),
        )),
    subtitles: pickCaptions(info),
  };
}

/**
 * Download into `folder`: the sound by default, or the picture alone (for
 * finding slides; it is thrown away afterwards). Returns the file's name.
 */
export function download(
  url: string,
  folder: string,
  signal: AbortSignal,
  onProgress: (percent: number) => void,
  what: "audio" | "video" = "audio",
): Promise<string> {
  const stem = what === "audio" ? "link-download" : "link-video";
  const clean = () => {
    for (const name of fs.readdirSync(folder))
      if (name.startsWith(stem + "."))
        fs.rmSync(path.join(folder, name), { force: true });
  };
  clean();
  return new Promise((resolve, reject) => {
    const child = spawn(
      "yt-dlp",
      [
        ...base,
        "--quiet",
        "--progress",
        "--newline",
        "--no-part",
        "--no-mtime",
        // Sound only where the site offers it separately; else a small video.
        "--format",
        what === "audio"
          ? "bestaudio/best[height<=480]/best"
          : "bestvideo[height<=720]/best[height<=720]/best",
        "--max-filesize",
        "2G",
        "--output",
        path.join(folder, `${stem}.%(ext)s`),
        "--",
        url,
      ],
      { signal, stdio: ["ignore", "pipe", "pipe"] },
    );
    let errors = "";
    let last = -1;
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      for (const match of chunk.matchAll(/\[download\]\s+(\d+(?:\.\d+)?)%/g)) {
        const percent = Math.floor(Number(match[1]));
        if (percent > last) onProgress((last = percent));
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      errors = (errors + chunk).slice(-20_000);
    });
    child.on("error", (e: NodeJS.ErrnoException) => {
      clean();
      reject(
        signal.aborted ? e : problem(explain(errors, e.code === "ENOENT")),
      );
    });
    child.on("close", (code) => {
      if (signal.aborted) {
        clean();
        return reject(signal.reason ?? new Error("Cancelled."));
      }
      const file = fs
        .readdirSync(folder)
        .find((name) => name.startsWith(stem + "."));
      if (code !== 0 || !file) {
        clean();
        return reject(
          problem(
            explain(
              errors || (code === 0 ? "file is larger than max-filesize" : ""),
            ),
          ),
        );
      }
      resolve(file);
    });
  });
}

/** Fetch the page's captions as WebVTT text, or null if they can't be had. */
export async function captions(
  url: string,
  folder: string,
  pick: NonNullable<LinkInfo["subtitles"]>,
  signal: AbortSignal,
): Promise<string | null> {
  const stem = "link-captions";
  const mine = () =>
    fs.readdirSync(folder).filter((name) => name.startsWith(stem + "."));
  const clean = () =>
    mine().forEach((name) =>
      fs.rmSync(path.join(folder, name), { force: true }),
    );
  clean();
  try {
    await exec(
      "yt-dlp",
      [
        ...base,
        "--skip-download",
        pick.kind === "manual" ? "--write-subs" : "--write-auto-subs",
        "--sub-langs",
        pick.lang,
        "--sub-format",
        "vtt/best",
        "--convert-subs",
        "vtt",
        "--output",
        path.join(folder, `${stem}.%(ext)s`),
        "--",
        url,
      ],
      { signal, timeout: 120_000, maxBuffer: 16 * 1024 * 1024 },
    );
    const file = mine().find((name) => name.endsWith(".vtt"));
    return file ? fs.readFileSync(path.join(folder, file), "utf8") : null;
  } catch (e) {
    if (signal.aborted) throw e;
    // Captions are a shortcut; without them the recording is transcribed.
    return null;
  } finally {
    clean();
  }
}
