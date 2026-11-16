import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fixture } from "../server/fixture.js";
import {
  startWeave,
  jobs,
  cancelJob,
  type PipelineProvider,
} from "../server/jobs.js";
import { dir, removeSession, sessions } from "../server/store.js";
import type { Session } from "../shared/types.js";

const created: Session[] = [];
after(() =>
  created.forEach((s) => {
    if (sessions.has(s.id)) removeSession(s);
  }),
);

/** The sample notebook with everything generated stripped back out. */
async function input() {
  const s = await fixture();
  created.push(s);
  s.mode = "live";
  s.transcript = [];
  s.windows = [];
  delete s.notes;
  s.photos.forEach((p) => delete p.analysis);
  s.photos[3].placement = { at: null, source: "none", reason: "no-time" };
  return s;
}
const wait = (id: string) => jobs.get(id)?.promise;

/** A labelled test double. It never calls a real provider. */
function double(overrides: Partial<PipelineProvider> = {}) {
  const calls = { transcribe: 0, photos: 0, outline: 0, talks: 0 };
  const provider: PipelineProvider = {
    window: 60,
    model: "test-double",
    pauses: async () => [],
    async transcribe(_file, index, start, end) {
      calls.transcribe++;
      return [
        {
          id: `t-${index}-0`,
          start,
          end,
          text: `Window ${index} speech`,
          rawText: `Window ${index} speech`,
          speaker: `${index + 1}A`,
          edited: false,
        },
      ];
    },
    async analyzePhoto(_s, id) {
      calls.photos++;
      return {
        title: `Slide ${id.slice(0, 6)}`,
        text: "text",
        description: "desc",
        unreadable: [],
      };
    },
    async outline(s) {
      calls.outline++;
      return {
        eventTitle: "Woven title",
        parts: [
          { kind: "talk", title: "One", speaker: "", start: 0, end: 62 },
          { kind: "other", title: "Break", speaker: "", start: 62, end: 100 },
          { kind: "talk", title: "Two", speaker: "", start: 100, end: 150 },
        ],
        untimed: [{ photoId: s.photos[3].id, at: 124 }],
      };
    },
    async talkNotes(_s, part, photos) {
      calls.talks++;
      return {
        title: part.title,
        speaker: "",
        summary: "Summary",
        // Deliberately forgets the photos: the pipeline must still place them.
        blocks: [
          {
            heading: "Only block",
            start: part.start,
            end: part.end,
            points: [`${photos.length} photos seen`],
            photoIds: [],
            slideNote: "",
            quote: "",
          },
        ],
        takeaways: [],
        mentions: [],
      };
    },
    ...overrides,
  };
  return { provider, calls };
}

test("a failure keeps finished work; resuming never repeats it", async () => {
  const s = await input();
  let fail = true;
  const { provider, calls } = double();
  const transcribe = provider.transcribe;
  provider.transcribe = async (file, index, start, end, signal) => {
    if (index === 2 && fail)
      throw new Error("Simulated network failure (test double)");
    return transcribe(file, index, start, end, signal);
  };
  startWeave(s, provider);
  await wait(s.id);
  assert.equal(s.job.status, "error");
  assert.match(s.job.error!, /Simulated/);
  assert.deepEqual(
    s.windows.map((w) => w.done),
    [true, true, false],
  );
  assert.equal(s.transcript.length, 2);
  assert.equal(s.notes, undefined);
  // The attendee fixes a term and pins a photo while it is broken.
  s.transcript[0].text = "Corrected by attendee";
  s.transcript[0].edited = true;
  s.photos[0].placement = { at: 20, source: "manual", reason: "" };
  fail = false;
  startWeave(s, provider);
  await wait(s.id);
  assert.equal(s.job.status, "completed");
  assert.equal(calls.transcribe, 3);
  assert.equal(calls.photos, 4);
  assert.equal(s.transcript[0].text, "Corrected by attendee");
  assert.equal(s.photos[0].placement.at, 20);
  assert.deepEqual(
    s.transcript.map((t) => t.start),
    [0, 60, 120],
  );
});

test("weaving splits talks, places every photo, and titles the notebook", async () => {
  const s = await input();
  s.titleAuto = true;
  const { provider, calls } = double();
  startWeave(s, provider);
  await wait(s.id);
  assert.equal(s.job.status, "completed", s.job.error);
  assert.equal(calls.talks, 2);
  assert.equal(s.title, "Woven title");
  assert.equal(s.titleAuto, false);
  const talks = s.notes!.talks;
  assert.deepEqual(
    talks.map((t) => t.kind),
    ["talk", "other", "talk"],
  );
  // The untimed photo was matched by content into the second talk.
  assert.deepEqual(s.photos[3].placement, {
    at: 124,
    source: "content",
    reason: "",
  });
  assert.deepEqual(talks[0].blocks[0].photoIds, [
    s.photos[0].id,
    s.photos[1].id,
  ]);
  assert.deepEqual(talks[2].blocks[0].photoIds, [
    s.photos[2].id,
    s.photos[3].id,
  ]);
  assert.equal(s.notes!.evidenceRevision, s.evidenceRevision);
  // Weaving again keeps personal notes and the previous version.
  talks[0].myNote = "Ask about the rubric";
  startWeave(s, provider);
  await wait(s.id);
  assert.equal(calls.transcribe, 3);
  assert.equal(calls.photos, 4);
  assert.equal(s.notes!.talks[0].myNote, "Ask about the rubric");
  assert.equal(s.previousNotes!.talks[0].myNote, "Ask about the rubric");
  const stored = JSON.parse(
    fs.readFileSync(path.join(dir(s.id), "session.json"), "utf8"),
  );
  assert.equal(stored.notes.talks[0].myNote, "Ask about the rubric");
});

test("new audio is transcribed without redoing what is already done", async () => {
  const s = await input();
  const { provider, calls } = double();
  startWeave(s, provider);
  await wait(s.id);
  assert.equal(calls.transcribe, 3);
  // A second part was recorded: the audio is now longer.
  s.audio!.duration = 200;
  provider.outline = async () => ({
    eventTitle: "",
    parts: [{ kind: "talk", title: "All", speaker: "", start: 0, end: 200 }],
    untimed: [],
  });
  startWeave(s, provider);
  await wait(s.id);
  assert.equal(s.job.status, "completed", s.job.error);
  assert.equal(calls.transcribe, 4);
  assert.deepEqual(
    s.windows.map((w) => [w.start, w.end]),
    [
      [0, 60],
      [60, 120],
      [120, 150],
      [150, 200],
    ],
  );
});

test("cancelling discards a late result, and a deleted notebook stays deleted", async () => {
  const s = await input();
  let entered!: () => void;
  const started = new Promise<void>((r) => (entered = r));
  let release!: () => void;
  const late = new Promise<void>((r) => (release = r));
  const { provider } = double({
    async transcribe(_file, index, start, end) {
      entered();
      await late;
      return [
        {
          id: `t-${index}-0`,
          start,
          end,
          text: "Late",
          rawText: "Late",
          speaker: "",
          edited: false,
        },
      ];
    },
    async analyzePhoto() {
      throw new Error("Should not run");
    },
  });
  startWeave(s, provider);
  await started;
  const cancellation = cancelJob(s.id);
  release();
  await cancellation;
  assert.equal(s.job.status, "cancelled");
  assert.equal(s.transcript.length, 0);
  assert.equal(jobs.has(s.id), false);
  const folder = dir(s.id);
  removeSession(s);
  assert.equal(fs.existsSync(folder), false);
  assert.equal(sessions.has(s.id), false);
});
