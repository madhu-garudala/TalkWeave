import { test, after } from "node:test";
import assert from "node:assert/strict";
import { captionLines, captionSegments } from "../server/captions.js";
import { pickCaptions } from "../server/link.js";
import { extractArticle } from "../server/page.js";
import { normalizeBrief, startBrief } from "../server/brief.js";
import { ask, cover, forget, missing } from "../server/ask.js";
import { pickSlides, slideChange } from "../server/slides.js";
import { timelineText } from "../server/weave.js";
import { jobs } from "../server/jobs.js";
import {
  createSession,
  migrate,
  removeSession,
  sessions,
} from "../server/store.js";
import { placePhotos } from "../shared/timeline.js";
import { byTalk } from "../shared/notepad.js";
import type { Photo, Segment, Session, Talk } from "../shared/types.js";

const created: Session[] = [];
after(() =>
  created.forEach((s) => {
    if (sessions.has(s.id)) removeSession(s);
  }),
);

test("automatic captions, which repeat each line as the next scrolls in, are kept once", () => {
  const vtt = `WEBVTT
Kind: captions
Language: en

00:00:00.160 --> 00:00:02.389 align:start position:0%
 
hello<00:00:00.480><c> everyone</c>

00:00:02.389 --> 00:00:02.399 align:start position:0%
hello everyone
 

00:00:02.399 --> 00:00:04.789 align:start position:0%
hello everyone
welcome<00:00:02.720><c> to</c><00:00:03.000><c> the</c><00:00:03.200><c> talk</c>

00:00:04.789 --> 00:00:04.799 align:start position:0%
welcome to the talk
 

00:00:04.799 --> 00:00:07.000 align:start position:0%
welcome to the talk
about R&amp;D &gt; hype.

00:00:30.000 --> 00:00:33.000
[Music]
`;
  assert.deepEqual(
    captionLines(vtt).map((l) => [l.start, l.text]),
    [
      [0.16, "hello everyone"],
      [2.399, "welcome to the talk"],
      [4.799, "about R&D > hype."],
      [30, "[Music]"],
    ],
  );
  const lines = captionSegments(vtt, 32);
  // A long silence starts a new line; nothing runs past the recording.
  assert.equal(lines.length, 2);
  assert.equal(
    lines[0].text,
    "hello everyone welcome to the talk about R&D > hype.",
  );
  assert.equal(lines[0].start, 0.16);
  assert.equal(lines[0].end, 7);
  assert.equal(lines[1].end, 32);
  assert.deepEqual(
    lines.map((l) => [l.id, l.speaker, l.edited, l.rawText === l.text]),
    [
      ["t-0-0", "", false, true],
      ["t-0-1", "", false, true],
    ],
  );
});

test("written captions with hours and commas are read, and split into sentences", () => {
  const vtt = `WEBVTT

1
01:00:01,000 --> 01:00:04,000
<v Ada>This first sentence is long enough to stand as a line of its own, truly.

2
01:00:04,000 --> 01:00:06,000
And a second one.
`;
  const lines = captionSegments(vtt, 4000);
  assert.equal(lines.length, 2);
  assert.equal(lines[0].start, 3601);
  assert.equal(lines[1].text, "And a second one.");
  assert.deepEqual(captionSegments("WEBVTT\n\nnothing timed here", 10), []);
});

test("captions are taken in the talk's own language, written ones first, never a translation", () => {
  const auto = { en: [], fr: [], "de-orig": [], de: [] };
  assert.deepEqual(
    pickCaptions({ language: "de", subtitles: {}, automatic_captions: auto }),
    { kind: "auto", lang: "de-orig" },
  );
  assert.deepEqual(
    pickCaptions({
      language: "en",
      subtitles: { "en-US": [], es: [] },
      automatic_captions: auto,
    }),
    { kind: "manual", lang: "en-US" },
  );
  // Only a Spanish translation was written for an English talk: use the automatic English.
  assert.deepEqual(
    pickCaptions({
      language: "en",
      subtitles: { es: [] },
      automatic_captions: { en: [], es: [] },
    }),
    { kind: "auto", lang: "en" },
  );
  assert.equal(pickCaptions({ subtitles: { live_chat: [] } }), null);
  assert.equal(pickCaptions({}), null);
  // Unknown language and only translations on offer: transcribe instead.
  assert.equal(pickCaptions({ automatic_captions: { fr: [], ja: [] } }), null);
  // Unknown language, but one track is marked as the original: that is the talk, not English.
  assert.deepEqual(
    pickCaptions({ automatic_captions: { "ja-orig": [], ja: [], en: [] } }),
    { kind: "auto", lang: "ja-orig" },
  );
  // Unknown language and nothing marks the original: do not guess English.
  assert.equal(pickCaptions({ automatic_captions: { ja: [], en: [] } }), null);
  assert.equal(pickCaptions({ subtitles: { ja: [], en: [] } }), null);
});

test("an article is reduced to its own text and links", () => {
  const html = `<!doctype html><html><head><title>Fallback &mdash; Site</title>
<meta property="og:title" content="Real &amp; proper title"><meta name='author' content='Ada Example'>
<style>p{color:red}</style><script>alert("x")</script></head><body>
<nav><a href="/elsewhere">Menu item one</a></nav>
<main><article><h1>Real &amp; proper title</h1>
<p>First paragraph with a <a href="/docs/guide#part">relative link</a>, an
<a href="javascript:alert(1)">unsafe one</a> and <a href="https://user:pw@example.org/x">a credentialed one</a>.</p>
<ul><li>Point one</li><li>Point&nbsp;two &#8212; with a dash</li></ul>
<h2>Second part</h2><p>${"More words here. ".repeat(40)}</p>
<form><input value="newsletter sign-up"></form></article></main>
<footer><a href="/terms">Terms of service</a></footer></body></html>`;
  const page = extractArticle(html, "https://www.example.com/blog/post");
  assert.deepEqual(page.source, {
    url: "https://www.example.com/blog/post",
    title: "Real & proper title",
    site: "example.com",
    author: "Ada Example",
  });
  assert.match(
    page.text,
    /^## Real & proper title\n\nFirst paragraph with a relative link/,
  );
  assert.match(page.text, /- Point one\n\n- Point two — with a dash/);
  assert.match(page.text, /## Second part/);
  assert.doesNotMatch(
    page.text,
    /alert|color:red|Menu item|Terms|newsletter|<|&nbsp;/,
  );
  assert.deepEqual(page.links, [
    { text: "relative link", url: "https://www.example.com/docs/guide" },
  ]);
  // A page with no article markup is read whole.
  const bare = extractArticle(
    "<title>Plain</title><p>Just this.</p>",
    "https://a.example/",
  );
  assert.equal(bare.source.title, "Plain");
  assert.equal(bare.text, "Just this.");
});

test("a brief keeps only quotes that are in the text and links that are on the page", async () => {
  const text =
    "Golden sets beat guesswork. We ran 200 traces every night, and recall rose to 88%.";
  const links = [{ text: "the paper", url: "https://example.com/paper" }];
  const draft = {
    summary: " Evals first. ",
    sections: [
      { heading: " Method ", points: ["Run 200 traces nightly.", " "] },
      { heading: "Empty", points: [] },
    ],
    quotes: [
      "“We ran 200 traces every night”",
      "Recall rose to ninety percent overnight.",
    ],
    links: [
      { label: "", url: "https://example.com/paper" },
      { label: "Invented", url: "https://evil.example/" },
      { label: "Again", url: "https://example.com/paper" },
    ],
  };
  const result = normalizeBrief(draft, { text, links }, "test-double");
  assert.equal(result.summary, "Evals first.");
  assert.deepEqual(result.sections, [
    { heading: "Method", points: ["Run 200 traces nightly."] },
  ]);
  assert.deepEqual(result.quotes, ["We ran 200 traces every night"]);
  assert.deepEqual(result.links, [
    { url: "https://example.com/paper", label: "the paper" },
  ]);

  // As a job: written, saved, and a failure is reported without losing the text.
  const s = createSession("A page");
  created.push(s);
  s.brief = {
    source: { url: null, title: "A page", site: "Pasted text", author: "" },
    text,
    links,
  };
  let seen = "";
  startBrief(s, {
    model: "test-double",
    writeBrief: async (brief) => {
      seen = brief.text;
      return draft;
    },
  });
  assert.equal(s.job.stage, "brief");
  await jobs.get(s.id)!.promise;
  assert.equal(seen, text);
  assert.equal(s.job.status, "completed");
  assert.equal(s.brief.result!.model, "test-double");
  startBrief(s, {
    model: "test-double",
    writeBrief: async () => {
      throw new Error("The brief came back incomplete. Try again.");
    },
  });
  await jobs.get(s.id)!.promise;
  assert.equal(s.job.status, "error");
  assert.match(s.job.error!, /incomplete/);
  assert.ok(s.brief.result, "the earlier brief is still there");
});

test("asking transcribes only the recent audio it has not already heard", async () => {
  assert.deepEqual(missing([], 100, 280), [{ start: 100, end: 280 }]);
  assert.deepEqual(missing([{ start: 0, end: 150 }], 100, 280), [
    { start: 150, end: 280 },
  ]);
  assert.deepEqual(
    missing(
      [
        { start: 120, end: 150 },
        { start: 200, end: 400 },
      ],
      100,
      280,
    ),
    [
      { start: 100, end: 120 },
      { start: 150, end: 200 },
    ],
  );
  // A sliver is not worth a request.
  assert.deepEqual(missing([{ start: 0, end: 279 }], 100, 280), []);
  assert.deepEqual(
    cover(
      [
        { start: 0, end: 100 },
        { start: 300, end: 400 },
      ],
      { start: 101, end: 250 },
    ),
    [
      { start: 0, end: 250 },
      { start: 300, end: 400 },
    ],
  );

  const captureId = "4f0c1c5e-7d0e-4d0e-9a57-0d7c1a9d2b11";
  const cuts: [number, number][] = [];
  const asked: { kind: string; question: string; timeline: string }[] = [];
  const provider = {
    cut: async (
      _in: string,
      _out: string,
      _signal?: AbortSignal,
      start = 0,
      length = 0,
    ) => {
      cuts.push([start, length]);
    },
    transcribe: async (
      _file: string,
      index: number,
      start: number,
      end: number,
    ) =>
      [
        {
          id: `t-${index}-0`,
          start,
          end,
          text: `speech from ${start} to ${end}`,
          rawText: "",
          speaker: `${index + 1}A`,
          edited: false,
        },
      ] satisfies Segment[],
    askTalk: async (
      kind: "suggest" | "ask",
      question: string,
      timeline: string,
    ) => {
      asked.push({ kind, question, timeline });
      return kind === "suggest"
        ? ["  Why 200   traces? ", "", "And the cost?"]
        : ["It was 88%.", "extra"];
    },
  };
  const base = {
    captureId,
    file: "recording.webm",
    folder: ".test-data",
    marks: [395],
    typed: [
      { at: 390, text: "eval gate??" },
      { at: 20, text: "too early to be sent" },
    ],
  };
  const signal = new AbortController().signal;
  const first = await ask(
    { ...base, elapsed: 400, window: 180, kind: "suggest", question: "" },
    signal,
    provider,
  );
  assert.deepEqual(cuts, [[220, 180]]);
  assert.deepEqual(first, {
    kind: "suggest",
    lines: ["Why 200 traces?", "And the cost?"],
    from: 220,
    to: 400,
  });
  assert.match(asked[0].timeline, /\[220s\] speech from 220 to 400/);
  assert.match(
    asked[0].timeline,
    /\[390s\] NOTE the attendee typed here: "eval gate\?\?"/,
  );
  assert.match(asked[0].timeline, /\[395s\] FLAG/);
  assert.doesNotMatch(asked[0].timeline, /too early|\(1A\)/);

  // A minute later: only the new minute is cut and sent, and one answer comes back.
  const second = await ask(
    {
      ...base,
      elapsed: 460,
      window: 180,
      kind: "ask",
      question: "was it 80%?",
    },
    signal,
    provider,
  );
  assert.deepEqual(cuts.slice(1), [[400, 60]]);
  assert.deepEqual(second.lines, ["It was 88%."]);
  assert.equal(asked[1].question, "was it 80%?");
  assert.match(
    asked[1].timeline,
    /speech from 220 to 400\n(.*\n)*.*speech from 400 to 460/,
  );

  // "Everything so far" fills in the start, in pieces a request will accept.
  await ask(
    { ...base, elapsed: 460, window: null, kind: "suggest", question: "" },
    signal,
    provider,
  );
  assert.deepEqual(cuts.slice(2), [[0, 220]]);
  await ask(
    { ...base, elapsed: 461, window: null, kind: "suggest", question: "" },
    signal,
    provider,
  );
  assert.equal(cuts.length, 3, "nothing new to hear");

  // Silence: no speech means no model call and a plain answer.
  forget(captureId);
  const calls = asked.length;
  const quiet = await ask(
    { ...base, elapsed: 700, window: 300, kind: "ask", question: "anything?" },
    signal,
    { ...provider, transcribe: async () => [] },
  );
  assert.equal(asked.length, calls);
  assert.match(quiet.lines[0], /No speech could be made out/);
  forget(captureId);

  // A failed request leaves nothing marked as heard, and frees the recording for another try.
  await assert.rejects(
    ask(
      { ...base, elapsed: 100, window: 180, kind: "suggest", question: "" },
      signal,
      {
        ...provider,
        transcribe: async () => {
          throw new Error("down");
        },
      },
    ),
    /down/,
  );
  const again = await ask(
    { ...base, elapsed: 100, window: 180, kind: "suggest", question: "" },
    signal,
    provider,
  );
  assert.deepEqual(cuts.at(-1), [0, 100]);
  assert.equal(again.from, 0);
  forget(captureId);
});

test("a slide is a picture that changes and then holds still", () => {
  const change = (seconds: number, at: number[]) =>
    Array.from({ length: seconds }, (_, i) =>
      i === 0 || at.includes(i) ? 1 : 0,
    );
  assert.deepEqual(pickSlides(change(40, [12, 30])), [
    { at: 0, grab: 11, held: 12 },
    { at: 11.5, grab: 29, held: 18 },
    { at: 29.5, grab: 39, held: 10 },
  ]);
  // A fade over three seconds is one change; a slide flicked past is skipped.
  assert.deepEqual(
    pickSlides(change(40, [10, 11, 12, 20, 22])).map((p) => p.at),
    [0, 9.5, 21.5],
  );
  // Constant motion (a speaker on camera) has no still pictures at all.
  assert.deepEqual(pickSlides(new Array(30).fill(1)), []);
  // More than can be read: keep the ones that stayed up longest, in order.
  const many = pickSlides(change(100, [10, 15, 40, 45, 80]), {
    changed: 0.05,
    still: 4,
    max: 3,
  });
  assert.deepEqual(
    many.map((p) => p.at),
    [14.5, 44.5, 79.5],
  );

  // The speaker's camera in a corner moves every second; it is not the slide.
  const cells = (on: number[]) => {
    const out = new Uint8Array(108);
    on.forEach((c) => (out[c] = 1));
    return out;
  };
  const corner = [94, 95, 106, 107];
  const seconds = Array.from({ length: 30 }, (_, i) =>
    cells(i === 15 ? [...corner, 0, 1, 2, 3, 12, 13, 14, 15, 16, 17] : corner),
  );
  const scores = slideChange(seconds);
  assert.equal(scores[10], 0);
  assert.ok(scores[15] > 0.05, `slide change scored ${scores[15]}`);
  assert.deepEqual(
    pickSlides(scores).map((p) => p.at),
    [0, 14.5],
  );
  // Most of the picture moving is motion, whatever the rest does.
  assert.equal(
    slideChange(
      Array.from({ length: 12 }, () =>
        cells(Array.from({ length: 90 }, (_, c) => c)),
      ),
    )[6],
    1,
  );
});

test("a frame from the video keeps its second; questions asked mid-talk reach the timeline as notes", () => {
  const photo = (
    id: string,
    source: Photo["placement"]["source"],
    at: number | null,
  ): Photo => ({
    id,
    name: id,
    original: id,
    display: id,
    sha256: id,
    captureTime: null,
    captureOffset: null,
    placement: { at, source, reason: at === null ? "no-time" : "" },
    analysis: {
      title: "Evals",
      text: "Golden set",
      description: "",
      unreadable: [],
    },
  });
  const s = {
    recordingSegments: [],
    photoTimezone: "+00:00",
    deviceOffset: 0,
    photos: [
      photo("p-frame", "frame", 42),
      photo("p-shot", "content", 50),
      photo("p-none", "none", null),
    ],
  };
  placePhotos(s);
  assert.deepEqual(
    s.photos.map((p) => p.placement.at),
    [42, 50, null],
  );
  assert.equal(s.photos[0].placement.source, "frame");
  const text = timelineText(
    {
      transcript: [],
      photos: s.photos,
      marks: [],
      typed: [],
      windows: [],
      asks: [
        {
          at: 44,
          kind: "ask",
          question: "what is an\neval gate?",
          answer: "A check that must pass.",
        },
        { at: 45, kind: "suggest", question: "", answer: "Why 200?" },
      ],
    },
    0,
    100,
  );
  assert.match(text, /\[42s\] PHOTO p-frame came on screen here\./);
  assert.match(text, /\[50s\] PHOTO p-shot taken here\./);
  assert.match(
    text,
    /\[44s\] NOTE the attendee wondered here: "what is an eval gate\?"/,
  );
  // The answer they were given is not evidence, and a request for questions says nothing.
  assert.doesNotMatch(text, /must pass|Why 200|\[45s\]/);

  const talks = [
    { id: "talk-1", kind: "talk", start: 0, end: 60 },
    { id: "talk-2", kind: "other", start: 60, end: 90 },
    { id: "talk-3", kind: "talk", start: 90, end: 200 },
  ] as Talk[];
  const grouped = byTalk(talks, [{ at: 70 }, { at: 10 }, { at: 199 }]);
  assert.deepEqual(
    [...grouped].map(([id, v]) => [id, v.map((x) => x.at)]),
    [
      ["talk-1", [10]],
      ["talk-3", [70, 199]],
    ],
  );
  // Notebooks saved before Ask existed open with none.
  assert.deepEqual(migrate({ schema: 2, typed: [] }).asks, []);
});
