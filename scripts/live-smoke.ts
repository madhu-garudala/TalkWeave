// The whole journey, for real, on synthetic material:
//
//   Chrome hears the synthetic meetup through a fake microphone -> the app
//   records it -> slides stamped with the moment they were "taken" are
//   dropped in -> OpenAI transcribes, reads and weaves -> the script checks
//   that every photo landed in the right talk.
//
//   npm run fixture && npm run test:live
//
// This spends a few cents on the key in .env. The key is passed to the
// server process only; it is never printed, logged or sent to the browser.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import dotenv from "dotenv";
import { chromium } from "@playwright/test";
import { retime } from "./synthetic.js";
import type { Session } from "../shared/types.js";

const fixture = path.resolve("fixtures/generated/meetup");
if (!fs.existsSync(path.join(fixture, "plan.json"))) {
  console.error("No synthetic meetup found. Run `npm run fixture` first.");
  process.exit(2);
}
const plan = JSON.parse(
  fs.readFileSync(path.join(fixture, "plan.json"), "utf8"),
) as {
  duration: number;
  talks: { speaker: string; about: string; start: number; end: number }[];
  slides: {
    file: string;
    talk: number;
    at: number;
    exif: boolean;
    title: string;
  }[];
};
const env = fs.existsSync(".env") ? dotenv.parse(fs.readFileSync(".env")) : {};
if (!env.OPENAI_API_KEY) {
  console.error(
    "OPENAI_API_KEY is not set in .env, so nothing was sent anywhere.",
  );
  process.exit(2);
}

const port = 3210;
const base = `http://127.0.0.1:${port}`;
const data = path.resolve(".test-data/live");
const results = path.resolve("fixtures/generated/live-result");
fs.rmSync(data, { recursive: true, force: true });
fs.rmSync(results, { recursive: true, force: true });
fs.mkdirSync(results, { recursive: true });

const server = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
  env: {
    ...process.env,
    ...env,
    PORT: String(port),
    DATA_DIR: data,
    TALKWEAVE_SKIP_ENV: "1",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverOutput = "";
server.stdout.on("data", (v) => (serverOutput += v));
server.stderr.on("data", (v) => (serverOutput += v));
const stop = () => server.kill("SIGTERM");
process.on("exit", stop);

async function main() {
  for (let i = 0; !serverOutput.includes("TalkWeave is running"); i++) {
    if (i > 150 || server.exitCode !== null)
      throw new Error("The app did not start:\n" + serverOutput);
    await new Promise((r) => setTimeout(r, 200));
  }
  const before = (await (await fetch(base + "/api/config")).json()) as {
    transcriptionModel: string;
    notesModel: string;
    budget: { reserved: number };
  };
  console.log(`Models: ${before.transcriptionModel} + ${before.notesModel}`);

  const browser = await chromium.launch({
    channel: "chrome",
    headless: true,
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      // Chrome plays this file into the page as if it were the microphone.
      `--use-file-for-fake-audio-capture=${path.join(fixture, "meetup.wav")}%noloop`,
    ],
  });
  try {
    const context = await browser.newContext({
      baseURL: base,
      permissions: ["microphone"],
      viewport: { width: 1440, height: 900 },
      acceptDownloads: true,
    });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(e.message));

    // 1. Listen.
    await page.goto("/");
    await page.getByRole("button", { name: "Start listening" }).click();
    await page
      .getByRole("button", { name: "Recording", exact: true })
      .waitFor();
    console.log(
      `Listening to the synthetic meetup (${Math.round(plan.duration)} s)…`,
    );
    // The attendee is in another tab while the talks happen.
    const elsewhere = await context.newPage();
    await elsewhere.goto("about:blank");
    await elsewhere.bringToFront();
    await new Promise((r) => setTimeout(r, 30_000));
    await page.bringToFront();
    // Back for a moment to jot a line and flag it, as an attendee would.
    await page
      .getByRole("textbox", { name: "Your notes" })
      .pressSequentially("check the 8 bit trick");
    await page.getByTitle("Recording controls").click();
    await page.getByRole("button", { name: /Flag this moment/ }).click();
    await elsewhere.bringToFront();
    await new Promise((r) => setTimeout(r, (plan.duration - 30 + 1.5) * 1000));
    await elsewhere.close();
    await page.bringToFront();
    if (!(await page.getByRole("button", { name: "Finish" }).isVisible()))
      await page.getByTitle("Recording controls").click();
    await page.getByRole("button", { name: "Finish" }).click();
    await page
      .getByRole("slider", { name: "Position in the recording" })
      .first()
      .waitFor({ timeout: 60_000 });
    const id = /#\/s\/([0-9a-f-]{36})/.exec(page.url())![1];
    const session = async () =>
      (await (await fetch(`${base}/api/sessions/${id}`)).json()) as Session;
    let s = await session();
    assert.ok(s.audio, "the recording was saved");
    assert.ok(
      Math.abs(s.audio.duration - plan.duration) < 6,
      `recorded ${s.audio.duration}s of a ${plan.duration}s meetup`,
    );
    assert.equal(s.startSource, "capture");
    assert.equal(s.marks.length, 1, "the flagged moment was kept");
    assert.equal(s.typed.length, 1, "the typed line was kept");
    assert.ok(
      Math.abs(s.typed[0].at - 30) < 5,
      `the typed line is timed at ${s.typed[0].at}s (written about 30s in)`,
    );
    console.log(
      `Recorded ${s.audio.duration.toFixed(1)} s; no drift warnings: ${s.captureWarnings.length === 0}`,
    );

    // 2. Photos, each stamped with the wall-clock moment it was taken.
    const started = Date.parse(s.recordingStart!);
    const files = await Promise.all(
      plan.slides.map(async (slide) => {
        const jpeg = fs.readFileSync(path.join(fixture, slide.file));
        return {
          name: slide.exif ? `IMG_${slide.file}` : `chat-${slide.file}`,
          mimeType: "image/jpeg",
          buffer: slide.exif
            ? await retime(jpeg, started + slide.at * 1000)
            : jpeg,
        };
      }),
    );
    await page.getByLabel("Photo files").setInputFiles(files);
    await page
      .locator(".photo-grid li")
      .nth(plan.slides.length - 1)
      .waitFor();
    s = await session();
    const photo = (file: string) =>
      s.photos.find((p) => p.name.endsWith(file))!;
    for (const slide of plan.slides.filter((v) => v.exif)) {
      const at = photo(slide.file).placement.at;
      assert.ok(
        at !== null && Math.abs(at - slide.at) <= 2,
        `${slide.file} placed at ${at}, taken at ${slide.at}`,
      );
    }
    await page.screenshot({
      path: path.join(results, "1-before-weaving.png"),
      fullPage: true,
    });

    // 3. Weave.
    await page.getByRole("button", { name: "Weave my notes" }).click();
    console.log("Weaving…");
    await page
      .getByRole("navigation", { name: "Talks" })
      .waitFor({ timeout: 10 * 60_000 });
    s = await session();
    assert.equal(s.job.status, "completed", s.job.error);
    await page.screenshot({
      path: path.join(results, "2-notes.png"),
      fullPage: true,
    });
    await page.getByRole("tab", { name: /Recording/ }).click();
    await page.locator(".photo-grid li").first().waitFor();
    await page.screenshot({
      path: path.join(results, "3-timeline.png"),
      fullPage: true,
    });

    // 4. Did the right things end up in the right places?
    const talks = s.notes!.talks.filter((t) => t.kind === "talk");
    const talkOf = (file: string) =>
      talks.find((t) =>
        t.blocks.some((b) => b.photoIds.includes(photo(file).id)),
      );
    const report: string[] = [];
    const check = (ok: boolean, label: string) => {
      report.push(`${ok ? "ok  " : "FAIL"} ${label}`);
      return ok;
    };
    let passed = true;
    passed =
      check(
        talks.length === plan.talks.length,
        `${talks.length} talks found (expected ${plan.talks.length})`,
      ) && passed;
    for (const [i, expected] of plan.talks.entries()) {
      const mine = plan.slides.filter((v) => v.talk === i);
      const homes = mine.map((v) => talkOf(v.file));
      const talk = homes[0];
      passed =
        check(
          !!talk && homes.every((h) => h === talk),
          `all ${mine.length} photos from ${expected.speaker}'s talk are in one talk`,
        ) && passed;
      if (!talk) continue;
      const text = JSON.stringify(talk).toLowerCase();
      passed =
        check(
          Math.abs(talk.start - expected.start) <= 15,
          `"${talk.title}" starts at ${talk.start.toFixed(0)}s (spoken from ${expected.start.toFixed(0)}s)`,
        ) && passed;
      passed =
        check(
          text.includes(expected.speaker.split(" ")[0].toLowerCase()),
          `names the speaker (${talk.speaker || "none"})`,
        ) && passed;
      passed =
        check(
          text.includes(expected.about),
          `covers the subject ("${expected.about}…")`,
        ) && passed;
      passed =
        check(
          talk.blocks.length > 0 && talk.takeaways.length > 0,
          `${talk.blocks.length} sections, ${talk.takeaways.length} takeaways`,
        ) && passed;
    }
    const first = talkOf(plan.slides[0].file);
    const second = talkOf(plan.slides.find((v) => v.talk === 1)!.file);
    passed =
      check(
        !!first && !!second && first !== second,
        "the two speakers' photos are in different talks",
      ) && passed;
    const untimed = plan.slides.find((v) => !v.exif)!;
    const guess = photo(untimed.file).placement;
    passed =
      check(
        guess.source === "content" &&
          guess.at !== null &&
          Math.abs(guess.at - untimed.at) <= 25,
        `the photo without a timestamp was matched by content to ${guess.at?.toFixed(0)}s (discussed around ${untimed.at.toFixed(0)}s)`,
      ) && passed;
    passed =
      check(
        /4\.1/.test(JSON.stringify(first)) && /88/.test(JSON.stringify(first)),
        "talk 1 keeps the numbers (4.1 GB, 88%)",
      ) && passed;
    passed =
      check(
        /200|two hundred/i.test(JSON.stringify(second)),
        "talk 2 keeps the numbers (200 traces)",
      ) && passed;
    passed =
      check(
        s.transcript.length > 10 &&
          s.transcript.every((t, i, all) => !i || t.start >= all[i - 1].start),
        `${s.transcript.length} timed transcript lines, in order`,
      ) && passed;
    passed =
      check(
        problems.length === 0,
        `no page errors${problems.length ? ": " + problems.join("; ") : ""}`,
      ) && passed;

    // 5. Keep what was produced, to read.
    for (const [route, file] of [
      ["export.html", "notes.html"],
      ["bundle.zip", "notes-with-audio.zip"],
    ]) {
      const response = await fetch(`${base}/api/sessions/${id}/${route}`);
      assert.ok(response.ok, `${route} exports`);
      fs.writeFileSync(
        path.join(results, file),
        Buffer.from(await response.arrayBuffer()),
      );
    }
    fs.writeFileSync(
      path.join(results, "notes.json"),
      JSON.stringify(s.notes, null, 2),
    );
    fs.writeFileSync(
      path.join(results, "transcript.txt"),
      s.transcript
        .map((t) => `[${t.start.toFixed(1)}] ${t.speaker} ${t.text}`)
        .join("\n") + "\n",
    );
    const after = (await (
      await fetch(base + "/api/config")
    ).json()) as typeof before;
    report.push(
      `Spending guard estimate for this run: $${(after.budget.reserved - before.budget.reserved).toFixed(2)} (an upper estimate, not a bill).`,
    );
    fs.writeFileSync(
      path.join(results, "report.txt"),
      report.join("\n") + "\n",
    );
    console.log(report.join("\n"));
    console.log(
      `\nOutput kept in fixtures/generated/live-result. Synthetic speech and slides: this shows the pipeline works, not how it copes with a real room.`,
    );
    if (!passed) process.exitCode = 1;
  } finally {
    await browser.close();
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  stop();
}
