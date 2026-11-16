// A hand-written sample notebook so the reading experience can be explored
// without a microphone or an API key. Nothing here comes from a model, and the
// audio is silence; the UI says so.
import sharp from "sharp";
import fs from "node:fs";
import path from "node:path";
import { createSession, dir, save, removeSession } from "./store.js";
import { importPhoto, hash } from "./media.js";
import { placePhotos } from "../shared/timeline.js";
import type { Segment, Talk } from "../shared/types.js";

const DURATION = 150;
const speech: [number, string, string][] = [
  [
    0,
    "1A",
    "Okay, welcome back everyone. Next up we have two lightning talks, three minutes each, so hold your questions.",
  ],
  [
    8,
    "1B",
    "Hi, I'm Priya. I want to convince you to write evals before you tune prompts.",
  ],
  [
    14,
    "1B",
    "Most teams ship an LLM feature by trying a few examples and saying it looks good. We call that vibes.",
  ],
  [
    22,
    "1B",
    "The problem is that every prompt change fixes one example and quietly breaks three others.",
  ],
  [
    29,
    "1B",
    "So start with a golden set. Fifty real inputs from your logs, each with a note on what a good answer must contain.",
  ],
  [
    38,
    "1B",
    "Then score every change against it. We use three graders: exact checks in code, a rubric scored by a second model, and a weekly human spot check.",
  ],
  [
    48,
    "1B",
    "The model-graded rubric agreed with our human reviewers about eighty five percent of the time, which was enough to catch regressions.",
  ],
  [
    56,
    "1B",
    "Fifty examples sounds small, but it took us from guessing to knowing. That's it, thank you.",
  ],
  [62, "1A", "Thank you Priya. Give us a second to switch laptops."],
  [
    76,
    "1C",
    "Thanks. I'm Marco, and this is about retrieval that doesn't lie.",
  ],
  [
    81,
    "1C",
    "Our support bot answered confidently from documents that did not contain the answer. The retrieval step returned something, so the model used it.",
  ],
  [
    91,
    "1C",
    "The first fix is chunking by heading instead of by a fixed number of tokens. A chunk should be one complete idea.",
  ],
  [
    100,
    "1C",
    "The second fix is hybrid search. Keyword search finds exact product names and error codes; vector search finds paraphrases. We merge both lists.",
  ],
  [
    111,
    "1C",
    "Third, a reranker reorders the top fifty and we keep five. That mattered more than changing the embedding model.",
  ],
  [
    120,
    "1C",
    "And last, the bot must quote the passage it used. If no passage scores above a threshold, it says it does not know and links to a human.",
  ],
  [
    131,
    "1C",
    "After that change wrong answers in our weekly audit dropped from roughly one in five to one in twenty.",
  ],
  [
    140,
    "1C",
    "The slides have the config we used. Come find me afterwards. Thanks.",
  ],
];

const slides = [
  {
    at: 12,
    title: "Evals before vibes",
    lines: [
      "Priya N. · Applied AI",
      "“Looks good to me” is not a test",
      "Every prompt change can break old cases",
    ],
  },
  {
    at: 41,
    title: "Three graders, one golden set",
    lines: [
      "1. Code checks — exact, cheap",
      "2. Model-graded rubric — ~85% agreement",
      "3. Weekly human spot check",
      "Golden set: 50 real inputs from logs",
    ],
  },
  {
    at: 104,
    title: "Retrieval that doesn't lie",
    lines: [
      "Chunk by heading, not by token count",
      "Hybrid search: keyword + vector",
      "Rerank top 50 → keep 5",
    ],
  },
  {
    at: null,
    title: "Answer only from quoted passages",
    lines: [
      "No passage above threshold → “I don't know”",
      "Wrong answers: ~1 in 5 → ~1 in 20",
      "Config: top_k=50, keep=5, min_score=0.62",
    ],
  },
];

const pad = (n: number) => String(n).padStart(2, "0");
/** EXIF-style local time and offset for an instant, in this machine's zone. */
function exifTime(ms: number) {
  const d = new Date(ms);
  const minutes = -d.getTimezoneOffset();
  return {
    DateTimeOriginal: `${d.getFullYear()}:${pad(d.getMonth() + 1)}:${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`,
    OffsetTimeOriginal: `${minutes < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(minutes) / 60))}:${pad(Math.abs(minutes) % 60)}`,
  };
}

function silence(seconds: number) {
  const wav = Buffer.alloc(44 + 16000 * 2 * seconds);
  wav.write("RIFF");
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  return wav;
}

export async function fixture() {
  const s = createSession("Sample: AI lightning talks", { mode: "fixture" });
  try {
    // Whole seconds, so the EXIF times written below land exactly.
    const start = Math.floor(Date.now() / 1000) * 1000 - 60 * 60 * 1000;
    const wav = silence(DURATION);
    fs.writeFileSync(path.join(dir(s.id), "sample.wav"), wav);
    s.audio = {
      playback: "sample.wav",
      duration: DURATION,
      parts: [
        {
          name: "sample-silence.wav",
          original: "sample.wav",
          file: "sample.wav",
          sha256: hash(wav),
          duration: DURATION,
        },
      ],
      // A drawn envelope that follows the authored speech; the file is silent.
      peaks: Array.from({ length: 300 }, (_, i) => {
        const t = (i / 300) * DURATION;
        const quiet = (t > 60 && t < 76) || t > 146;
        return Math.round(
          quiet
            ? 6 + 4 * Math.abs(Math.sin(i * 1.7))
            : 38 + 34 * Math.abs(Math.sin(i * 0.9) * Math.cos(i * 0.23)),
        );
      }),
    };
    s.recordingStart = new Date(start).toISOString();
    s.startSource = "capture";
    s.recordingSegments = [
      {
        wallStart: s.recordingStart,
        wallEnd: new Date(start + DURATION * 1000).toISOString(),
        mediaStart: 0,
        mediaEnd: DURATION,
      },
    ];
    s.marks = [48];
    s.typed = [
      { at: 44, text: "golden set: try on our own prompts" },
      { at: 113, text: "reranker before new embeddings!" },
    ];
    s.windows = [{ start: 0, end: DURATION, done: true }];
    s.transcript = speech.map(([at, speaker, text], i): Segment => ({
      id: `t-0-${i}`,
      start: at,
      end: speech[i + 1]?.[0] ?? DURATION,
      text,
      rawText: text,
      speaker,
      edited: false,
    }));
    for (const [i, slide] of slides.entries()) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="${i < 2 ? "#14213d" : "#1f2a1f"}"/><text x="72" y="92" fill="#e9c46a" font-family="Helvetica, Arial, sans-serif" font-size="22">SAMPLE SLIDE ${i + 1} · written for the TalkWeave demo</text><text x="72" y="210" fill="#ffffff" font-family="Helvetica, Arial, sans-serif" font-size="56" font-weight="bold">${slide.title.replace(/&/g, "&amp;")}</text>${slide.lines.map((l, j) => `<text x="72" y="${320 + j * 82}" fill="#e6e6e6" font-family="Helvetica, Arial, sans-serif" font-size="36">${l.replace(/&/g, "&amp;")}</text>`).join("")}</svg>`;
      let image = sharp(Buffer.from(svg)).jpeg({ quality: 88 });
      // The last slide has no camera timestamp, like a screenshot or a photo
      // sent through a chat app, to show how those are handled.
      if (slide.at !== null)
        image = image.withExif({ IFD2: exifTime(start + slide.at * 1000) });
      const p = await importPhoto(s, {
        originalname: `sample-slide-${i + 1}.jpg`,
        buffer: await image.toBuffer(),
      });
      p.analysis = {
        title: slide.title,
        text: slide.lines.join("\n"),
        description: `A slide titled “${slide.title}” with ${slide.lines.length} lines of text.`,
        unreadable: [],
      };
      s.photos.push(p);
    }
    placePhotos(s);
    s.photos[3].placement = { at: 124, source: "content", reason: "" };
    const [p1, p2, p3, p4] = s.photos.map((p) => p.id);
    const talk = (t: Omit<Talk, "kind" | "myNote" | "edited">): Talk => ({
      ...t,
      kind: "talk",
      myNote: "",
      edited: false,
    });
    s.notes = {
      generatedAt: new Date().toISOString(),
      evidenceRevision: 0,
      model: "",
      talks: [
        talk({
          id: "talk-1",
          title: "Evals before vibes",
          speaker: "Priya N.",
          start: 0,
          end: 62,
          summary:
            "Priya argues that teams should build a small evaluation set before tuning prompts. Checking a few examples by eye hides regressions; a golden set of fifty real inputs with three kinds of grader turned her team's guessing into measurement.",
          blocks: [
            {
              id: "talk-1-b1",
              heading: "Why eyeballing fails",
              start: 8,
              end: 29,
              points: [
                "Most teams ship an LLM feature by trying a handful of examples and deciding it “looks good” — she calls this vibes.",
                "Every prompt change tends to fix the example you are looking at while quietly breaking several others.",
              ],
              photoIds: [p1],
              slideNote:
                "The title slide adds the line “‘Looks good to me’ is not a test.”",
              quote:
                "every prompt change fixes one example and quietly breaks three others",
            },
            {
              id: "talk-1-b2",
              heading: "A golden set and three graders",
              start: 29,
              end: 62,
              points: [
                "Start with a golden set: fifty real inputs taken from logs, each annotated with what a good answer must contain.",
                "Score every change against it with three graders: exact checks in code, a rubric scored by a second model, and a weekly human spot check.",
                "The model-graded rubric agreed with human reviewers about 85% of the time, which was enough to catch regressions.",
                "Fifty examples is small, but it moved the team from guessing to knowing.",
              ],
              photoIds: [p2],
              slideNote:
                "The slide describes the code checks as “exact, cheap” and lists the graders in the order they are run.",
              quote: "",
            },
          ],
          takeaways: [
            "Build a golden set of about fifty real inputs before touching the prompt again.",
            "Combine cheap code checks, a model-graded rubric, and a periodic human review.",
            "Measure how often the model grader agrees with humans before trusting it.",
          ],
          mentions: [
            {
              name: "Golden set",
              detail:
                "Fifty logged inputs with notes on what a good answer contains.",
            },
            {
              name: "Model-graded rubric",
              detail:
                "A second model scoring answers; about 85% agreement with reviewers.",
            },
          ],
        }),
        {
          id: "talk-2",
          kind: "other",
          title: "Switching laptops",
          speaker: "",
          start: 62,
          end: 76,
          summary: "",
          blocks: [],
          takeaways: [],
          mentions: [],
          myNote: "",
          edited: false,
        },
        talk({
          id: "talk-3",
          title: "Retrieval that doesn't lie",
          speaker: "Marco",
          start: 76,
          end: DURATION,
          summary:
            "Marco describes how a support bot answered confidently from documents that did not contain the answer, and the four changes that fixed it: chunking by heading, hybrid search, reranking, and refusing to answer without a quotable passage.",
          blocks: [
            {
              id: "talk-3-b1",
              heading: "The failure",
              start: 76,
              end: 91,
              points: [
                "The support bot gave confident answers from documents that did not actually contain the answer.",
                "Retrieval always returned something, so the model used whatever it was given.",
              ],
              photoIds: [],
              slideNote: "",
              quote: "",
            },
            {
              id: "talk-3-b2",
              heading: "Better chunks, hybrid search, reranking",
              start: 91,
              end: 120,
              points: [
                "Chunk documents by heading rather than a fixed token count, so each chunk is one complete idea.",
                "Use hybrid search: keyword search finds exact product names and error codes, vector search finds paraphrases, and the two result lists are merged.",
                "A reranker reorders the top fifty results and only five are kept. This mattered more than changing the embedding model.",
              ],
              photoIds: [p3],
              slideNote: "",
              quote: "A chunk should be one complete idea.",
            },
            {
              id: "talk-3-b3",
              heading: "Quote the source or say “I don't know”",
              start: 120,
              end: DURATION,
              points: [
                "The bot must quote the passage it used. If no passage scores above a threshold, it says it does not know and links to a human.",
                "Wrong answers in the weekly audit dropped from roughly one in five to one in twenty.",
              ],
              photoIds: [p4],
              slideNote:
                "The slide gives the configuration that was not read aloud: top_k=50, keep=5, min_score=0.62.",
              quote: "",
            },
          ],
          takeaways: [
            "Chunk by heading so each chunk stands on its own.",
            "Merge keyword and vector results, then rerank and keep only a few.",
            "Make the bot quote its source and decline when nothing scores high enough.",
          ],
          mentions: [
            {
              name: "Hybrid search",
              detail: "Keyword plus vector search with merged results.",
            },
            {
              name: "Reranker",
              detail: "Reorders the top fifty; five are kept.",
            },
          ],
        }),
      ],
    };
    s.job = { status: "completed", stage: "", done: 0, total: 0 };
    save(s);
    return s;
  } catch (e) {
    removeSession(s);
    throw e;
  }
}
