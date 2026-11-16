import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type { Block, Session } from "../shared/types.js";
import { localOffset, placePhotos } from "../shared/timeline.js";

export const DATA = path.resolve(process.env.DATA_DIR || ".data");
fs.mkdirSync(DATA, { recursive: true, mode: 0o700 });
export const sessions = new Map<string, Session>();

export function dir(id: string) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("Invalid session ID.");
  return path.join(DATA, id);
}

export function atomic(file: string, value: unknown) {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Sessions written before the timeline rework stored 30-second transcript
 * windows, interval "alignments" and claim-based notes. Carry everything the
 * attendee could have touched across; nothing is discarded silently.
 */
export function migrate(old: any): Session {
  if (old.schema === 2) {
    // Added after schema 2 shipped: lines typed in the notepad.
    old.typed ??= [];
    // And later: what was asked while listening.
    old.asks ??= [];
    return old as Session;
  }
  const duration: number = old.audio?.duration || 0;
  const photoIds = new Set<string>();
  const sections: any[] = old.notes?.sections || [];
  const blocks: Block[] = sections.map((section, i) => {
    const claims: any[] = section.claims || [];
    const cited = claims
      .flatMap((c) => c.transcriptIds || [])
      .map((id: string) => (old.transcript || []).find((t: any) => t.id === id))
      .filter(Boolean);
    const photos = [
      ...new Set<string>(claims.flatMap((c) => c.photoIds || [])),
    ].filter((id) => !photoIds.has(id));
    photos.forEach((id) => photoIds.add(id));
    return {
      id: section.id || `block-${i + 1}`,
      heading: section.title || "",
      start: cited.length ? Math.min(...cited.map((t: any) => t.start)) : 0,
      end: cited.length ? Math.max(...cited.map((t: any) => t.end)) : duration,
      points: claims
        .filter((c) => c.kind !== "slide-observation")
        .map((c) => String(c.text)),
      photoIds: photos,
      slideNote: claims
        .filter((c) => c.kind === "slide-observation")
        .map((c) => String(c.text))
        .join(" "),
      quote: "",
    };
  });
  const session: Session = {
    schema: 2,
    id: old.id,
    title: old.title || "Untitled",
    titleAuto: false,
    createdAt: old.createdAt || new Date().toISOString(),
    revision: old.revision || 0,
    evidenceRevision: old.evidenceRevision || 0,
    mode: old.mode === "fixture" ? "fixture" : "live",
    recordingStart: old.recordingStart || null,
    startSource: old.capture ? "capture" : old.recordingStart ? "manual" : null,
    photoTimezone: old.photoTimezone || localOffset(),
    deviceOffset: old.deviceOffset || 0,
    recordingSegments: old.recordingSegments || [],
    audio: old.audio
      ? {
          playback: old.audio.playback,
          duration,
          parts: [
            {
              name: old.audio.name,
              original: old.audio.original,
              file: old.audio.playback,
              sha256: old.audio.sha256,
              duration,
              captureId: old.capture?.id,
            },
          ],
          peaks: [],
        }
      : undefined,
    marks: [],
    typed: [],
    asks: [],
    captureWarnings: old.capture?.warnings || [],
    photos: (old.photos || []).map((p: any) => ({
      id: p.id,
      name: p.name,
      original: p.original,
      display: p.display,
      sha256: p.sha256,
      captureTime: p.captureTime ?? null,
      captureOffset: p.captureOffset ?? null,
      placement:
        p.alignment?.manual && p.alignment.status === "matched"
          ? { at: p.alignment.start, source: "manual", reason: "" }
          : { at: null, source: "none", reason: "no-time" },
      analysis: p.analysis
        ? {
            title: "",
            text: p.analysis.text || "",
            description: p.analysis.description || "",
            unreadable: p.analysis.uncertainties || [],
          }
        : undefined,
    })),
    windows: (old.completedChunks || [])
      .slice()
      .sort((a: number, b: number) => a - b)
      .map((i: number) => ({
        start: i * 30,
        end: Math.min(duration, (i + 1) * 30),
        done: true,
      })),
    transcript: (old.transcript || []).map((t: any) => ({
      id: t.id,
      start: t.start,
      end: t.end,
      text: t.text,
      rawText: t.rawText ?? t.text,
      speaker: "",
      edited: !!t.edited,
    })),
    notes: blocks.length
      ? {
          talks: [
            {
              id: "talk-1",
              kind: "talk",
              title: old.title || "Untitled",
              speaker: old.speaker || "",
              start: 0,
              end: duration,
              summary: "",
              blocks,
              takeaways: [],
              mentions: [],
              myNote: sections
                .map((s) => s.userNote)
                .filter(Boolean)
                .join("\n\n"),
              edited: sections.some((s) => s.edited),
            },
          ],
          generatedAt: old.notes.generatedAt || new Date().toISOString(),
          evidenceRevision: old.notes.inputRevision ?? 0,
          model: "",
        }
      : undefined,
    job: {
      status:
        old.job?.status === "running" ? "error" : old.job?.status || "idle",
      stage: "",
      done: 0,
      total: 0,
      error:
        old.job?.status === "running"
          ? "Weaving was interrupted."
          : old.job?.error,
    },
  };
  placePhotos(session);
  return session;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

for (const entry of fs
  .readdirSync(DATA, { withFileTypes: true })
  .filter((e) => e.isDirectory() && /^[a-z0-9-]+$/.test(e.name))) {
  const file = path.join(DATA, entry.name, "session.json");
  if (!fs.existsSync(file)) continue;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (raw.schema !== 2 && typeof raw.title !== "string") continue;
    const s = migrate(raw);
    sessions.set(s.id, s);
  } catch {
    console.error(
      `Skipped unreadable session ${entry.name}; its files are untouched.`,
    );
  }
}

// Run only after the HTTP port is acquired; a failed second startup must not
// rewrite a live process's state on disk.
export function recoverOnStartup() {
  for (const s of sessions.values()) {
    const file = path.join(dir(s.id), "session.json");
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    if (stored.schema !== 2) {
      // Keep the pre-migration file so the upgrade can be undone by hand.
      fs.copyFileSync(file, path.join(dir(s.id), "session.v1.json"));
      atomic(file, s);
    }
    if (s.job.status === "running") {
      s.job = {
        ...s.job,
        status: "error",
        error:
          s.job.stage === "fetch" || s.job.stage === "slides"
            ? "The download stopped when the app restarted."
            : s.job.stage === "brief"
              ? "Writing the brief stopped when the app restarted."
              : "Weaving stopped when the app restarted. Everything finished so far is saved.",
      };
      atomic(file, s);
    }
  }
}

export function save(s: Session) {
  if (!sessions.has(s.id)) throw new Error("Session no longer exists.");
  s.revision++;
  atomic(path.join(dir(s.id), "session.json"), s);
}

export function createSession(
  title: string,
  options: {
    mode?: Session["mode"];
    titleAuto?: boolean;
    timezone?: string;
  } = {},
): Session {
  const s: Session = {
    schema: 2,
    id: randomUUID(),
    title,
    titleAuto: options.titleAuto ?? false,
    createdAt: new Date().toISOString(),
    revision: 0,
    evidenceRevision: 0,
    mode: options.mode ?? "live",
    recordingStart: null,
    startSource: null,
    photoTimezone: options.timezone || localOffset(),
    deviceOffset: 0,
    recordingSegments: [],
    marks: [],
    typed: [],
    asks: [],
    captureWarnings: [],
    photos: [],
    windows: [],
    transcript: [],
    job: { status: "idle", stage: "", done: 0, total: 0 },
  };
  fs.mkdirSync(dir(s.id), { recursive: true, mode: 0o700 });
  sessions.set(s.id, s);
  save(s);
  return s;
}

export function removeSession(s: Session) {
  fs.rmSync(dir(s.id), { recursive: true, force: true });
  sessions.delete(s.id);
}

// A local circuit breaker against runaway requests, not a bill. Each request
// reserves a rough, deliberately generous estimate before it is sent.
const ledgerFile = path.join(DATA, "budget.json");
const ledger: {
  reserved: number;
  requests: { at: string; kind: string; allowance: number }[];
} = fs.existsSync(ledgerFile)
  ? JSON.parse(fs.readFileSync(ledgerFile, "utf8"))
  : { reserved: 0, requests: [] };

export function budget() {
  const n = Number(process.env.TEST_BUDGET_USD || 50);
  return {
    limit: Number.isFinite(n) && n > 0 ? n : 50,
    reserved: Math.round(ledger.reserved * 100) / 100,
  };
}

export function reserve(kind: string, allowance: number) {
  if (ledger.reserved + allowance > budget().limit)
    throw new Error(
      `The local spending guard ($${budget().limit}) has been reached. It is an estimate, not your bill: check actual usage in your OpenAI dashboard, then raise TEST_BUDGET_USD in .env or clear .data/budget.json and restart.`,
    );
  ledger.reserved += allowance;
  ledger.requests.push({ at: new Date().toISOString(), kind, allowance });
  atomic(ledgerFile, ledger);
}
