// Builds a synthetic "meetup": a host and two lightning talks in different
// computer voices, with a little room noise, plus the slides an attendee
// would have photographed. It is test material, not a recording of an event.
//
//   npm run fixture   ->  fixtures/generated/meetup/
//
// plan.json records when each talk and each slide happens, so the live test
// can check that photos end up in the right talk.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { slidePhoto } from "./synthetic.js";

const out = path.resolve("fixtures/generated/meetup");
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

type Line = {
  voice: string;
  text: string;
  pauseAfter?: number;
  slide?: string;
};
const HOST = "Samantha";
const ANA = "Karen";
const TOM = "Daniel";

const slides: Record<
  string,
  {
    talk: number | null;
    title: string;
    lines: string[];
    exif: boolean;
    colors?: { bg: string; ink: string };
  }
> = {
  "ana-1": {
    talk: 0,
    title: "Shrinking a model to fit a phone",
    lines: [
      "Ana Ruiz · Fieldnote",
      "7B model, 4-bit quantized",
      "14 GB → 4.1 GB on disk",
    ],
    exif: true,
  },
  "ana-2": {
    talk: 0,
    title: "What quantization cost us",
    lines: [
      "Accuracy on our eval: 91% → 88%",
      "Speed on a 2023 phone: 18 tokens/sec",
      "Fix: keep the first and last layers at 8-bit",
    ],
    exif: true,
  },
  "tom-1": {
    talk: 1,
    title: "Agents need receipts",
    lines: [
      "Tom Becker · Ledgerline",
      "Log every tool call: input, output, cost",
      "One trace ID per user request",
    ],
    exif: true,
    colors: { bg: "#18222e", ink: "#f2f2ee" },
  },
  // Sent to the attendee by a friend over chat: no camera timestamp survives.
  "tom-2": {
    talk: 1,
    title: "The replay test",
    lines: [
      "Re-run yesterday's 200 traces nightly",
      "Flag any step whose tool output changed",
      "Caught 3 silent API changes in a month",
    ],
    exif: false,
    colors: { bg: "#18222e", ink: "#f2f2ee" },
  },
};

const script: Line[] = [
  {
    voice: HOST,
    text: "Alright everyone, welcome back. We have two lightning talks before the break. Three minutes each, and I will cut you off. First up is Ana.",
    pauseAfter: 1.2,
  },
  {
    voice: ANA,
    text: "Thanks. I'm Ana Ruiz from Fieldnote, and I want to tell you how we shrank a language model until it fit on a phone.",
    slide: "ana-1",
  },
  {
    voice: ANA,
    text: "We started with a seven billion parameter model. At full precision it takes fourteen gigabytes. Nobody is downloading that.",
  },
  {
    voice: ANA,
    text: "So we quantized it to four bits per weight. That brought it down to four point one gigabytes, small enough to ship in the app.",
    pauseAfter: 0.6,
  },
  {
    voice: ANA,
    text: "Here is what it cost us. On our own evaluation set, accuracy dropped from ninety one percent to eighty eight percent.",
    slide: "ana-2",
  },
  {
    voice: ANA,
    text: "And on a two year old phone we get about eighteen tokens per second, which feels fine for short answers.",
  },
  {
    voice: ANA,
    text: "The trick that won most of the accuracy back was keeping the first and the last layers at eight bits and only squeezing the middle.",
  },
  {
    voice: ANA,
    text: "So if you take one thing away: measure on your own data before and after, because public benchmarks hid the drop from us. Thank you.",
    pauseAfter: 1,
  },
  {
    voice: HOST,
    text: "Thank you Ana. Quick reminder, the pizza arrives at eight. Next we have Tom. Tom, whenever you're ready.",
    pauseAfter: 1.5,
  },
  {
    voice: TOM,
    text: "Hello. I'm Tom Becker, I work at Ledgerline, and my talk is called agents need receipts.",
    slide: "tom-1",
  },
  {
    voice: TOM,
    text: "Our support agent calls six different tools. When it gave a wrong answer, we had no idea which step went wrong.",
  },
  {
    voice: TOM,
    text: "So now we log every single tool call: the input, the output, and what it cost. And every user request gets one trace I D that ties those calls together.",
    pauseAfter: 0.6,
  },
  {
    voice: TOM,
    text: "The part I'm proudest of is what we call the replay test. Every night we re-run yesterday's two hundred traces against the live tools.",
    slide: "tom-2",
  },
  {
    voice: TOM,
    text: "If a tool returns something different from what it returned yesterday, that step gets flagged for a human to look at.",
  },
  {
    voice: TOM,
    text: "In the first month, the replay test caught three silent A P I changes from vendors before any customer noticed.",
  },
  {
    voice: TOM,
    text: "It costs us about forty dollars a night to run. That is far cheaper than one bad week. Thanks very much.",
    pauseAfter: 0.8,
  },
  { voice: HOST, text: "Great, thank you both. Let's take ten minutes." },
];

function run(command: string, args: string[]) {
  return execFileSync(command, args, {
    stdio: ["ignore", "pipe", "pipe"],
  }).toString();
}
const seconds = (file: string) =>
  Number(
    run("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "csv=p=0",
      file,
    ]),
  );

const installed = run("say", ["-v", "?"]);
const voice = (name: string) =>
  new RegExp(`^${name}\\b`, "m").test(installed) ? ["-v", name] : [];

// Speak each line, then lay the lines end to end with their pauses.
const parts: string[] = [];
const starts: number[] = [];
let cursor = 0.8;
const filters: string[] = [];
for (const [i, line] of script.entries()) {
  const file = path.join(out, `line-${i}.aiff`);
  run("say", [...voice(line.voice), "-r", "178", "-o", file, line.text]);
  parts.push(file);
  starts.push(cursor);
  filters.push(
    `[${i}:a]aresample=48000,adelay=${Math.round(cursor * 1000)}:all=1[a${i}]`,
  );
  cursor += seconds(file) + (line.pauseAfter ?? 0.35);
}
const duration = cursor + 0.8;
const wav = path.join(out, "meetup.wav");
run("ffmpeg", [
  "-v",
  "error",
  "-y",
  ...parts.flatMap((file) => ["-i", file]),
  "-f",
  "lavfi",
  "-i",
  `anoisesrc=color=pink:amplitude=0.012:duration=${duration.toFixed(2)}:sample_rate=48000`,
  "-filter_complex",
  `${filters.join(";")};${script.map((_, i) => `[a${i}]`).join("")}amix=inputs=${script.length}:normalize=0,volume=0.8[speech];[speech][${script.length}:a]amix=inputs=2:normalize=0:duration=longest[out]`,
  "-map",
  "[out]",
  "-ac",
  "1",
  "-ar",
  "48000",
  "-c:a",
  "pcm_s16le",
  wav,
]);
run("ffmpeg", [
  "-v",
  "error",
  "-y",
  "-i",
  wav,
  "-c:a",
  "aac",
  "-b:a",
  "96k",
  path.join(out, "meetup.m4a"),
]);
for (const file of parts) fs.unlinkSync(file);

const talkStart = [
  script.findIndex((l) => l.voice === ANA),
  script.findIndex((l) => l.voice === TOM),
];
const talkEnd = [
  script.map((l) => l.voice).lastIndexOf(ANA),
  script.map((l) => l.voice).lastIndexOf(TOM),
];
const end = (i: number) =>
  (starts[i + 1] ?? duration) - (script[i].pauseAfter ?? 0.35);
const plan = {
  note: "Synthetic test material generated by scripts/create-fixture.ts. Not a recording of a real event.",
  audio: "meetup.wav",
  duration: seconds(wav),
  talks: [
    {
      speaker: "Ana Ruiz",
      about: "quantiz",
      start: starts[talkStart[0]],
      end: end(talkEnd[0]),
    },
    {
      speaker: "Tom Becker",
      about: "receipt",
      start: starts[talkStart[1]],
      end: end(talkEnd[1]),
    },
  ],
  slides: [] as {
    file: string;
    talk: number | null;
    at: number;
    exif: boolean;
    title: string;
  }[],
};
for (const [i, line] of script.entries()) {
  if (!line.slide) continue;
  const slide = slides[line.slide];
  const file = `${line.slide}.jpg`;
  // No capture time is written here: the live test stamps each photo with
  // the moment it "was taken" relative to when its own recording started.
  fs.writeFileSync(
    path.join(out, file),
    await slidePhoto(slide, undefined, slide.colors),
  );
  // People raise the phone a few seconds after a slide appears.
  plan.slides.push({
    file,
    talk: slide.talk,
    at: Math.round((starts[i] + 4) * 10) / 10,
    exif: slide.exif,
    title: slide.title,
  });
}
fs.writeFileSync(path.join(out, "plan.json"), JSON.stringify(plan, null, 2));
fs.writeFileSync(
  path.join(out, "script.txt"),
  script
    .map((l, i) => `[${starts[i].toFixed(1)}s] ${l.voice}: ${l.text}`)
    .join("\n") + "\n",
);
console.log(
  `Synthetic meetup written to fixtures/generated/meetup: ${Math.round(plan.duration)} s of computer-voiced speech, ${plan.slides.length} slides. Not a real recording.`,
);
