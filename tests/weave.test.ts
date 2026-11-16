import { test } from "node:test";
import assert from "node:assert/strict";
import {
  carryMyNotes,
  matchByContent,
  normalizeOutline,
  normalizeTalk,
  planWindows,
  timelineText,
  type DraftTalk,
} from "../server/weave.js";
import type { Photo, Segment, Talk } from "../shared/types.js";

const photo = (id: string, at: number | null, title = ""): Photo => ({
  id,
  name: id,
  original: id,
  display: id,
  sha256: id,
  captureTime: null,
  captureOffset: null,
  placement:
    at === null
      ? { at, source: "none", reason: "no-time" }
      : { at, source: "clock", reason: "" },
  analysis: { title, text: "slide text", description: "", unreadable: [] },
});
const line = (
  i: number,
  start: number,
  text: string,
  speaker = "1A",
): Segment => ({
  id: `t-0-${i}`,
  start,
  end: start + 5,
  text,
  rawText: text,
  speaker,
  edited: false,
});

test("transcription windows are cut in pauses, never mid-word when one is available", () => {
  const pauses = [
    { start: 100, end: 100.4 },
    { start: 250, end: 252 },
    { start: 290, end: 290.4 },
    { start: 560, end: 561 },
  ];
  const windows = planWindows(0, 700, pauses, 300);
  // The longest pause in the last 40% of each window wins.
  assert.deepEqual(
    windows.map((w) => [w.start, w.end]),
    [
      [0, 251],
      // No pause near the limit: fall back to a hard cut.
      [251, 551],
      [551, 700],
    ],
  );
  assert.ok(windows.every((w) => w.end - w.start <= 300 && !w.done));
  // Windows tile the audio exactly, including when extending a finished plan.
  const more = planWindows(700, 760, [], 300);
  assert.deepEqual(
    more.map((w) => [w.start, w.end]),
    [[700, 760]],
  );
  assert.deepEqual(planWindows(0, 0.01, [], 300), []);
});

test("speech, photos and flags are interleaved in time order for the model", () => {
  const text = timelineText(
    {
      transcript: [
        line(0, 0, "Welcome."),
        line(1, 20, "Evals matter."),
        line(2, 40, "Thanks."),
      ],
      photos: [
        photo("p-b", 25, "Evals"),
        photo("p-a", 3, "Title"),
        photo("p-none", null),
      ],
      marks: [22],
      typed: [{ at: 21, text: "try  this\nat work" }],
      windows: [{ start: 0, end: 60, done: true }],
    },
    0,
    60,
  );
  const order = text
    .split("\n")
    .map((l) =>
      l.replace(/^\[(\d+)s\].*?(PHOTO \S+|FLAG|NOTE|\(1A\)).*$/, "$1 $2"),
    );
  assert.deepEqual(order, [
    "0 (1A)",
    "3 PHOTO p-a",
    "20 (1A)",
    "21 NOTE",
    "22 FLAG",
    "25 PHOTO p-b",
    "40 (1A)",
  ]);
  assert.ok(!text.includes("p-none"));
  // A slice only contains its own stretch.
  assert.ok(
    !timelineText(
      {
        transcript: [line(0, 0, "a"), line(1, 20, "b")],
        photos: [],
        marks: [],
        typed: [],
        windows: [],
      },
      10,
      30,
    ).includes("[0s]"),
  );
});

test("an outline is made to cover the whole recording with no overlaps or holes", () => {
  const parts = normalizeOutline(
    [
      { kind: "talk", title: "Second", speaker: "", start: 200, end: 390 },
      { kind: "talk", title: "First", speaker: "Ada", start: 8, end: 210 },
      { kind: "other", title: "Break", speaker: "", start: 390, end: 395 },
      { kind: "talk", title: "Third", speaker: "", start: 520, end: 9999 },
    ],
    600,
    [photo("p-1", 450)],
  );
  assert.equal(parts[0].start, 0);
  assert.equal(parts.at(-1)!.end, 600);
  for (let i = 1; i < parts.length; i++)
    assert.equal(parts[i].start, parts[i - 1].end);
  assert.deepEqual(
    parts.map((p) => p.title),
    ["First", "Second", "Break", "Third"],
  );
  // 395–520 was skipped by the model: it is kept, merged with the break, and
  // because the attendee photographed something there it gets notes.
  assert.equal(parts[2].kind, "talk");
  assert.deepEqual([parts[2].start, parts[2].end], [390, 520]);
  // Nothing usable still yields one talk covering everything.
  assert.deepEqual(normalizeOutline([], 90, []), [
    { kind: "talk", title: "", speaker: "", start: 0, end: 90 },
  ]);
});

test("a few seconds of handover joins the talk it introduces instead of becoming its own entry", () => {
  const parts = normalizeOutline(
    [
      { kind: "other", title: "Welcome", speaker: "", start: 0, end: 12 },
      { kind: "talk", title: "First", speaker: "", start: 12, end: 180 },
      { kind: "other", title: "Next up", speaker: "", start: 180, end: 186 },
      { kind: "talk", title: "Second", speaker: "", start: 186, end: 360 },
      { kind: "other", title: "Coffee", speaker: "", start: 360, end: 900 },
      { kind: "talk", title: "Third", speaker: "", start: 900, end: 1080 },
      { kind: "other", title: "Thanks", speaker: "", start: 1080, end: 1090 },
    ],
    1090,
    [],
  );
  assert.deepEqual(
    parts.map((p) => [p.title, p.start, p.end]),
    [
      ["First", 0, 180],
      ["Second", 180, 360],
      // A real break stays, so the notes show where the time went.
      ["Coffee", 360, 900],
      ["Third", 900, 1090],
    ],
  );
  // A recording with no talk in it at all is left as it is.
  assert.equal(
    normalizeOutline(
      [{ kind: "other", title: "Room noise", speaker: "", start: 0, end: 20 }],
      20,
      [],
    ).length,
    1,
  );
});

test("a photo with no timestamp is matched to the stretch of speech that shares its wording", () => {
  const speech = [
    line(0, 0, "Welcome back everyone, two talks before the break."),
    line(1, 10, "We shrank a language model until it fit on a phone."),
    line(2, 20, "Quantized to four bits it came down to four gigabytes."),
    line(3, 60, "Our support agent calls six different tools."),
    line(4, 70, "So now we log every single tool call."),
    line(5, 90, "The part I am proudest of is what we call the replay test."),
    line(
      6,
      97,
      "Every night we re-run yesterday's two hundred traces against the live tools.",
    ),
    line(
      7,
      104,
      "If a tool returns something different, that step gets flagged.",
    ),
    line(8, 120, "Thanks very much."),
  ];
  const slide = photo("p-1", null, "The replay test");
  slide.analysis!.text =
    "Re-run yesterday's 200 traces nightly\nFlag any step whose tool output changed\nCaught 3 silent API changes in a month";
  assert.equal(matchByContent(slide, speech), 90);
  // A slide whose words are nowhere, or everywhere, is left unplaced.
  const unrelated = photo("p-2", null, "Quarterly revenue by region");
  unrelated.analysis!.text = "EMEA APAC Americas";
  assert.equal(matchByContent(unrelated, speech), null);
  assert.equal(matchByContent(slide, []), null);
});

test("a slide note is dropped when the block has no slide, or only reads the slide back", () => {
  const shown = photo("p-9", 160, "Three graders, one golden set");
  shown.analysis!.text =
    "1. Code checks\n2. Model-graded rubric\n3. Weekly human spot check";
  const copied = normalizeTalk(
    draft([
      {
        heading: "A",
        start: 100,
        end: 150,
        points: ["Point."],
        photoIds: ["p-9"],
        slideNote:
          "Three graders, one golden set 1. Code checks 2. Model-graded rubric 3. Weekly human spot check",
        quote: "",
      },
    ]),
    part,
    0,
    [shown],
    transcript,
  );
  assert.equal(copied.blocks[0].slideNote, "");

  const talk = normalizeTalk(
    draft([
      {
        heading: "A",
        start: 100,
        end: 150,
        points: ["Point."],
        photoIds: ["p-1"],
        slideNote: "Adds a URL.",
        quote: "",
      },
      {
        heading: "B",
        start: 150,
        end: 200,
        points: ["Point."],
        photoIds: [],
        slideNote: "Same slide as above.",
        quote: "",
      },
    ]),
    part,
    0,
    [photo("p-1", 110)],
    transcript,
  );
  assert.deepEqual(
    talk.blocks.map((b) => b.slideNote),
    ["Adds a URL.", ""],
  );
});

const draft = (blocks: DraftTalk["blocks"]): DraftTalk => ({
  title: "Evals before vibes",
  speaker: "",
  summary: "Summary.",
  blocks,
  takeaways: ["Write evals.", " "],
  mentions: [
    { name: "", detail: "dropped" },
    { name: "Golden set", detail: "50 inputs" },
  ],
});
const part = {
  kind: "talk" as const,
  title: "Working title",
  speaker: "Priya",
  start: 100,
  end: 200,
};
const transcript = [
  line(
    0,
    100,
    "Every prompt change fixes one example, and quietly breaks three others.",
  ),
  line(1, 150, "Start with a golden set."),
];

test("every photo taken during a talk ends up in its notes exactly once", () => {
  const photos = [photo("p-1", 110), photo("p-2", 160), photo("p-3", 195)];
  const talk = normalizeTalk(
    draft([
      {
        heading: "Why",
        start: 100,
        end: 140,
        points: ["Point."],
        photoIds: ["p-1", "p-ghost"],
        slideNote: "",
        quote: "",
      },
      {
        heading: "How",
        start: 140,
        end: 180,
        points: ["Point."],
        photoIds: ["p-1"],
        slideNote: "",
        quote: "",
      },
    ]),
    part,
    2,
    photos,
    transcript,
  );
  assert.deepEqual(
    talk.blocks.map((b) => b.photoIds),
    [["p-1"], ["p-2", "p-3"]],
  );
  assert.deepEqual(
    talk.blocks.map((b) => b.id),
    ["talk-3-b1", "talk-3-b2"],
  );
  assert.equal(talk.speaker, "Priya");
  assert.deepEqual(talk.takeaways, ["Write evals."]);
  assert.deepEqual(talk.mentions, [
    { name: "Golden set", detail: "50 inputs" },
  ]);
  // A talk the model returned empty still shows the photos.
  const empty = normalizeTalk(
    draft([]),
    part,
    0,
    [photo("p-9", 120, "Slide title")],
    transcript,
  );
  assert.equal(empty.blocks.length, 1);
  assert.deepEqual(empty.blocks[0].photoIds, ["p-9"]);
  assert.equal(empty.blocks[0].heading, "Slide title");
});

test("quotes must be the speaker's words; times are kept inside the talk", () => {
  const talk = normalizeTalk(
    draft([
      {
        heading: "Real",
        start: 90,
        end: 500,
        points: ["x"],
        photoIds: [],
        slideNote: "",
        quote:
          "“Every prompt change fixes one example and quietly breaks three others”",
      },
      {
        heading: "Invented",
        start: 150,
        end: 160,
        points: ["y"],
        photoIds: [],
        slideNote: "",
        quote: "Evals are the new unit tests of the future.",
      },
      {
        heading: "Empty",
        start: 170,
        end: 180,
        points: ["  "],
        photoIds: [],
        slideNote: "",
        quote: "",
      },
    ]),
    part,
    0,
    [],
    transcript,
  );
  assert.equal(talk.blocks.length, 2);
  assert.match(talk.blocks[0].quote, /^Every prompt change/);
  assert.deepEqual([talk.blocks[0].start, talk.blocks[0].end], [100, 200]);
  assert.equal(talk.blocks[1].quote, "");
});

test("personal notes follow the talk they overlap when notes are woven again", () => {
  const make = (
    id: string,
    start: number,
    end: number,
    myNote = "",
    kind: Talk["kind"] = "talk",
  ): Talk => ({
    id,
    kind,
    title: id,
    speaker: "",
    start,
    end,
    summary: "",
    blocks: [],
    takeaways: [],
    mentions: [],
    myNote,
    edited: false,
  });
  const fresh = [
    make("talk-1", 0, 95),
    make("talk-2", 95, 200),
    make("talk-3", 200, 300),
  ];
  carryMyNotes(
    {
      talks: [
        make("old-1", 0, 100, "Ask Priya for the rubric"),
        make("old-2", 100, 300, "Try hybrid search"),
      ],
      generatedAt: "",
      evidenceRevision: 0,
      model: "",
    },
    fresh,
  );
  assert.deepEqual(
    fresh.map((t) => t.myNote),
    ["Ask Priya for the rubric", "Try hybrid search", ""],
  );
});
