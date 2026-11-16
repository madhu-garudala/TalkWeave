// A brief of a page of text. No recording, no timeline: fetch (or be given)
// the text, summarise it once, and keep only what the text can back up.
import { save, sessions } from "./store.js";
import { jobs } from "./jobs.js";
import * as openai from "./provider.js";
import { squash } from "./weave.js";
import type { Brief, Session } from "../shared/types.js";

const one = (text: string) => text.replace(/\s+/g, " ").trim();

/** Keep what the page supports: real quotes, and only links it contains. */
export function normalizeBrief(
  draft: openai.DraftBrief,
  brief: Pick<Brief, "text" | "links">,
  model: string,
): NonNullable<Brief["result"]> {
  const text = squash(brief.text);
  const known = new Map(brief.links.map((l) => [l.url, l]));
  const used = new Set<string>();
  return {
    summary: draft.summary.trim(),
    sections: draft.sections
      .map((s) => ({
        heading: one(s.heading),
        points: s.points.map(one).filter(Boolean),
      }))
      .filter((s) => s.points.length),
    quotes: draft.quotes
      .map((q) => one(q).replace(/^["“”']+|["“”']+$/g, ""))
      .filter((q) => q.length > 12 && text.includes(squash(q)))
      .slice(0, 4),
    links: draft.links
      .filter((l) => {
        if (!known.has(l.url) || used.has(l.url)) return false;
        used.add(l.url);
        return true;
      })
      .map((l) => ({
        url: l.url,
        label: one(l.label) || known.get(l.url)!.text,
      }))
      .slice(0, 8),
    generatedAt: new Date().toISOString(),
    model,
  };
}

export function startBrief(
  s: Session,
  provider: { writeBrief: typeof openai.writeBrief; model: string } = {
    writeBrief: openai.writeBrief,
    model: openai.notesModel(),
  },
) {
  if (jobs.has(s.id)) throw new Error("This brief is already being written.");
  if (!s.brief) throw new Error("This notebook has no page to summarise.");
  const brief = s.brief;
  const controller = new AbortController();
  const { signal } = controller;
  s.job = { status: "running", stage: "brief", done: 0, total: 1 };
  save(s);
  const promise = (async () => {
    try {
      const draft = await provider.writeBrief(brief, signal);
      signal.throwIfAborted();
      if (!sessions.has(s.id)) return;
      brief.result = normalizeBrief(draft, brief, provider.model);
      s.job = { status: "completed", stage: "", done: 0, total: 0 };
      save(s);
    } catch (e) {
      if (sessions.has(s.id)) {
        s.job = {
          status: signal.aborted ? "cancelled" : "error",
          stage: "brief",
          done: 0,
          total: 0,
          error: signal.aborted
            ? "Writing the brief was stopped."
            : openai.safeError(e),
        };
        save(s);
      }
    } finally {
      jobs.delete(s.id);
    }
  })();
  jobs.set(s.id, { controller, promise });
}
