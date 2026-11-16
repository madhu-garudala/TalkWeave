import fs from "node:fs";
import path from "node:path";
import { dir } from "./store.js";
import { validateNotes } from "./weave.js";
import type { Session, Talk } from "../shared/types.js";
import { clock } from "../shared/types.js";
import { byTimeline, wallAt } from "../shared/timeline.js";
import { typedByTalk } from "../shared/notepad.js";

export const escape = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

/** Name of the recording inside an export bundle. */
export const audioName = (s: Session) =>
  "audio" + (path.extname(s.audio?.playback || "") || ".mp3");

export function manifest(s: Session, audio = false) {
  return {
    schemaVersion: 2,
    session: { id: s.id, title: s.title, mode: s.mode, createdAt: s.createdAt },
    exportedAt: new Date().toISOString(),
    audioIncluded: audio,
    originalImagesIncluded: false,
    notesStale: s.notes?.evidenceRevision !== s.evidenceRevision,
    recordingStart: s.recordingStart,
    recordingStartSource: s.startSource,
    recordingSegments: s.recordingSegments,
    photoTimezoneAssumption: s.photoTimezone,
    photoClockAdjustmentSeconds: s.deviceOffset,
    captureWarnings: s.captureWarnings,
    source: s.link ?? null,
    marks: s.marks,
    typed: s.typed,
    asks: s.asks,
    audio: s.audio
      ? {
          duration: s.audio.duration,
          path: audio ? audioName(s) : null,
          parts: s.audio.parts.map(({ name, sha256, duration }) => ({
            name,
            sha256,
            duration,
          })),
        }
      : null,
    photos: s.photos.map(
      ({
        id,
        name,
        sha256,
        captureTime,
        captureOffset,
        placement,
        analysis,
      }) => ({
        id,
        name,
        sha256,
        captureTime,
        captureOffset,
        placement,
        analysis,
        anchor: `#${id}`,
      }),
    ),
    transcript: s.transcript,
    notes: s.notes,
  };
}

const style = `
:root{color-scheme:light dark;--ink:#1d1b16;--soft:#6b6558;--line:#ddd6c6;--paper:#faf7f0;--card:#fff;--thread:#c8552b}
@media(prefers-color-scheme:dark){:root{--ink:#ece7da;--soft:#a39c8c;--line:#35322b;--paper:#141310;--card:#1c1b17;--thread:#f08a5d}}
*{box-sizing:border-box}
body{margin:0 auto;max-width:820px;padding:48px 24px 96px;background:var(--paper);color:var(--ink);font:17px/1.65 ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
h1,h2,h3{font-family:ui-serif,"Iowan Old Style","Palatino Linotype",Georgia,serif;line-height:1.2;margin:0}
h1{font-size:2.4rem;letter-spacing:-.01em}
h2{font-size:1.7rem;margin-top:.25rem}
h3{font-size:1.15rem;margin:0 0 .5rem}
a{color:var(--thread)}
p{margin:.6rem 0;overflow-wrap:anywhere}
small,.meta,figcaption,time{color:var(--soft);font-size:.85rem}
time{font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:.8rem;white-space:nowrap}
header{border-bottom:1px solid var(--line);padding-bottom:28px;margin-bottom:8px}
nav ol{padding-left:1.3rem;margin:.75rem 0 0}
nav li{margin:.2rem 0}
audio{width:100%;margin-top:16px}
.talk{border-top:1px solid var(--line);padding-top:36px;margin-top:44px}
.talk:target,.block:target,li:target,figure:target{outline:2px solid var(--thread);outline-offset:8px;border-radius:6px}
.summary{font-size:1.1rem}
.block{border-left:2px solid var(--line);padding:2px 0 2px 20px;margin:28px 0}
.block ul{padding-left:1.1rem;margin:.4rem 0}
.block li{margin:.35rem 0}
figure{margin:16px 0}
img{display:block;max-width:100%;height:auto;border-radius:8px;border:1px solid var(--line)}
.typed{list-style:none;padding:0;margin:6px 0}.typed time{margin-right:8px}
.slide,.mine,.other{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 16px;margin:14px 0}
.label{display:block;font-size:.72rem;letter-spacing:.08em;text-transform:uppercase;color:var(--soft);margin-bottom:2px}
blockquote{margin:14px 0;padding-left:16px;border-left:3px solid var(--thread);font-family:ui-serif,Georgia,serif;font-style:italic}
.other{color:var(--soft);margin-top:36px}
dl{margin:.4rem 0}dt{font-weight:600;margin-top:.5rem}dd{margin:0;color:var(--soft)}
details{border-top:1px solid var(--line);margin-top:56px;padding-top:20px}
summary{cursor:pointer;font-weight:600}
.transcript{list-style:none;padding:0}
.transcript li{display:grid;grid-template-columns:4.5rem 1fr;gap:8px;padding:5px 0}
.transcript p{margin:0}
footer{margin-top:56px;border-top:1px solid var(--line);padding-top:16px}
@media print{body{background:#fff;color:#000;font-size:11pt;padding:0;max-width:none}audio{display:none}img,figure,.block{break-inside:avoid}img{max-height:80vh}h2,h3{break-after:avoid}details{display:block}details>*{display:block}}
`;

export function exportHtml(s: Session, audio = false) {
  if (!s.notes) throw new Error("Weave the notes before exporting.");
  validateNotes(s, s.notes);
  if (
    audio &&
    (!s.audio || !fs.existsSync(path.join(dir(s.id), s.audio.playback)))
  )
    throw new Error("The recording is missing from this notebook.");
  const e = escape;
  const images = new Map<string, string>();
  for (const p of s.photos) {
    const file = path.join(dir(s.id), p.display);
    if (!fs.existsSync(file))
      throw new Error("A photo file is missing, so the export was stopped.");
    images.set(
      p.id,
      `data:image/jpeg;base64,${fs.readFileSync(file).toString("base64")}`,
    );
  }
  const shown = new Set<string>();
  const wall = (at: number) => {
    const ms = wallAt(s.recordingSegments, at);
    return ms === null
      ? ""
      : new Date(ms).toLocaleTimeString("en-US", {
          hour: "numeric",
          minute: "2-digit",
        });
  };
  const figure = (id: string) => {
    const p = s.photos.find((v) => v.id === id)!;
    shown.add(id);
    const where =
      p.placement.at === null
        ? "not placed on the timeline"
        : `${clock(p.placement.at)} into the recording` +
          (p.placement.source === "content"
            ? " (matched by content)"
            : p.placement.source === "manual"
              ? " (placed by hand)"
              : "");
    return `<figure id="${e(p.id)}"><img src="${images.get(id)}" alt="${e(p.analysis?.description || p.analysis?.title || p.name)}"><figcaption>${e(p.analysis?.title || p.name)} · ${e(where)}</figcaption></figure>`;
  };
  const talks = s.notes.talks.filter((t) => t.kind === "talk");
  const typed = typedByTalk(s.notes.talks, s.typed);
  const mine = (t: Talk) => {
    const lines = typed.get(t.id) || [];
    return lines.length || t.myNote
      ? `<div class="mine"><span class="label">My notes</span>${lines.length ? `<ul class="typed">${lines.map((n) => `<li><time>${clock(n.at)}</time> ${e(n.text)}</li>`).join("")}</ul>` : ""}${t.myNote ? `<p>${e(t.myNote).replaceAll("\n", "<br>")}</p>` : ""}</div>`
      : "";
  };
  const body = s.notes.talks
    .map((t) => {
      if (t.kind === "other")
        return `<p class="other" id="${e(t.id)}"><time>${clock(t.start)}–${clock(t.end)}</time> ${e(t.title)}</p>`;
      const n = talks.indexOf(t) + 1;
      return `<section class="talk" id="${e(t.id)}"><p class="meta">${talks.length > 1 ? `Talk ${n} of ${talks.length} · ` : ""}<time>${clock(t.start)}–${clock(t.end)}</time>${wall(t.start) ? ` · ${e(wall(t.start))}` : ""}${t.speaker ? ` · ${e(t.speaker)}` : ""}</p><h2>${e(t.title)}</h2>${t.summary ? `<p class="summary">${e(t.summary)}</p>` : ""}${t.blocks
        .map(
          (b) =>
            `<div class="block" id="${e(b.id)}"><time>${clock(b.start)}</time><h3>${e(b.heading)}</h3>${b.points.length ? `<ul>${b.points.map((p) => `<li>${e(p)}</li>`).join("")}</ul>` : ""}${b.quote ? `<blockquote>“${e(b.quote)}”</blockquote>` : ""}${b.photoIds.map(figure).join("")}${b.slideNote ? `<div class="slide"><span class="label">On the slide</span>${e(b.slideNote)}</div>` : ""}</div>`,
        )
        .join(
          "",
        )}${t.takeaways.length ? `<h3>Takeaways</h3><ul>${t.takeaways.map((v) => `<li>${e(v)}</li>`).join("")}</ul>` : ""}${t.mentions.length ? `<h3>Mentioned</h3><dl>${t.mentions.map((m) => `<dt>${e(m.name)}</dt><dd>${e(m.detail)}</dd>`).join("")}</dl>` : ""}${mine(t)}${t.edited ? "<p><small>Edited by hand after weaving.</small></p>" : ""}</section>`;
    })
    .join("");
  const loose = byTimeline(s.photos).filter((p) => !shown.has(p.id));
  const stale = s.notes.evidenceRevision !== s.evidenceRevision;
  const date = new Date(s.recordingStart || s.createdAt).toLocaleDateString(
    "en-US",
    { weekday: "long", year: "numeric", month: "long", day: "numeric" },
  );
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; media-src 'self'; script-src 'none'; base-uri 'none'; form-action 'none'"><title>${e(s.title)} — TalkWeave</title><style>${style}</style></head><body><header><p class="meta">TalkWeave notes${s.mode === "fixture" ? " · sample notebook, written by hand" : ""}</p><h1>${e(s.title)}</h1><p class="meta">${e(date)}${s.audio ? ` · ${clock(s.audio.duration)} recorded` : ""} · ${s.photos.length} photo${s.photos.length === 1 ? "" : "s"}</p>${s.link ? `<p class="meta">From ${e(s.link.site)}${s.link.author ? ` · ${e(s.link.author)}` : ""}: <a href="${e(s.link.url)}">${e(s.link.title)}</a></p>` : ""}${audio ? `<audio controls preload="metadata" src="${audioName(s)}"></audio><p><small>Times in these notes are positions in this recording.</small></p>` : "<p><small>The recording is not part of this file. Times are positions in the original recording.</small></p>"}${stale ? "<p><strong>Photos, timing or the transcript changed after these notes were woven, so parts may be out of date.</strong></p>" : ""}${talks.length > 1 ? `<nav aria-label="Talks"><ol>${talks.map((t) => `<li><a href="#${e(t.id)}">${e(t.title)}</a>${t.speaker ? ` <small>${e(t.speaker)}</small>` : ""}</li>`).join("")}</ol></nav>` : ""}</header><main>${body}${loose.length ? `<section class="talk" id="more-photos"><h2>Other photos</h2><p class="meta">Taken outside the recording or without a usable timestamp.</p>${loose.map((p) => figure(p.id)).join("")}</section>` : ""}<details id="transcript"><summary>Full transcript</summary><p><small>Machine transcription. Use your browser's Find to search it.</small></p><ol class="transcript">${s.transcript.map((t) => `<li id="${e(t.id)}"><time>${clock(t.start)}</time><p>${e(t.text)}${t.edited ? " <small>(corrected)</small>" : ""}</p></li>`).join("")}</ol></details></main><footer><small>Woven by TalkWeave from a recording and the attendee's own photos. Notes are AI-written: check anything important against the transcript. Photos are embedded without location data.</small></footer></body></html>`;
}
