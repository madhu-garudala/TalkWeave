import { test, expect, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Session } from "../../shared/types";

// A stand-in for "a page on the web": a local server with one recording on
// it and one page with nothing to play. The real downloader (yt-dlp) fetches it.
let site: Server;
let base = "";
const hits = new Map<string, number>();
const seconds = 6;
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

// A recorded talk in miniature: three "slides" held for six seconds each,
// with sound underneath.
let video: Buffer | undefined;
function deck() {
  if (video) return video;
  const file = path.resolve(".test-data/deck.mp4");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  execFileSync("ffmpeg", [
    "-v",
    "error",
    "-y",
    ...["0x102030", "0xd0d0d0", "0x803010"].flatMap((colour) => [
      "-f",
      "lavfi",
      "-i",
      `color=c=${colour}:s=640x360:d=6:r=10`,
    ]),
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=18",
    "-filter_complex",
    "[0:v][1:v][2:v]concat=n=3[v]",
    "-map",
    "[v]",
    "-map",
    "3:a",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    file,
  ]);
  return (video = fs.readFileSync(file));
}

const installed = (() => {
  try {
    execFileSync("yt-dlp", ["--version"]);
    return true;
  } catch {
    return false;
  }
})();
test.skip(!installed, "yt-dlp is not installed");

test.beforeAll(async () => {
  site = createServer((req, res) => {
    if (req.url?.startsWith("/endless.wav")) {
      // Says it is a long recording, sends the start of it, then stalls.
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": wav.length * 50,
      });
      if (req.method === "HEAD") res.end();
      else res.write(wav);
    } else if (req.url?.startsWith("/broken.wav")) {
      // Looks fine when checked, then hangs up as soon as it is asked for again.
      const asked = (hits.get(req.url) || 0) + 1;
      hits.set(req.url, asked);
      if (asked > 1 && req.method !== "HEAD") return void req.socket.destroy();
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": wav.length,
      });
      res.end();
    } else if (req.url?.startsWith("/keynote.wav")) {
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": wav.length,
      });
      res.end(req.method === "HEAD" ? undefined : wav);
    } else if (req.url?.startsWith("/deck.mp4")) {
      res.writeHead(200, {
        "Content-Type": "video/mp4",
        "Content-Length": deck().length,
      });
      res.end(req.method === "HEAD" ? undefined : deck());
    } else if (req.url?.startsWith("/essay")) {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        `<!doctype html><html><head><title>Ignored</title><meta property="og:title" content="Evals before embeddings"><meta property="og:site_name" content="The Weave Blog"><meta name="author" content="Ada Example"><script>var secret = "never shown";</script></head><body><nav><a href="/home">Home page of the site</a></nav><article><h1>Evals before embeddings</h1>${Array.from({ length: 12 }, (_, i) => `<p>Paragraph ${i + 1}: a golden set of 200 traces caught more regressions than any new embedding model did, &amp; it cost less. See <a href="/paper-${i}">the paper number ${i}</a>.</p>`).join("")}</article><footer>Copyright nobody</footer></body></html>`,
      );
    } else {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        "<!doctype html><title>An article</title><p>Only words here.</p>",
      );
    }
  });
  await new Promise<void>((done) => site.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
});
test.afterAll(() => {
  site.closeAllConnections();
  site.close();
});

const sessionId = (page: Page) => /#\/s\/([0-9a-f-]{36})/.exec(page.url())![1];
const load = async (page: Page) =>
  (await (
    await page.request.get(`/api/sessions/${sessionId(page)}`)
  ).json()) as Session;

test("a link to a recording on the web becomes a notebook", async ({
  page,
}) => {
  await page.goto("/");
  const before = await page.locator(".notebooks li").count();
  await page.getByRole("button", { name: "From a link" }).click();
  const box = page.getByRole("textbox", {
    name: "Link to a video, a recording or an article",
  });
  await expect(box).toBeFocused();

  // A page with nothing to play is refused at once, and leaves no empty notebook.
  await box.fill(`${base}/article`);
  await box.press("Enter");
  await expect(page.getByText(/No video or audio was found/)).toBeVisible({
    timeout: 60_000,
  });
  await expect(box).toBeEnabled();
  expect(page.url()).not.toContain("#/s/");
  await expect(page.locator(".notebooks li")).toHaveCount(before);
  // So is something that isn't a web address.
  await box.fill("--exec=id");
  await box.press("Enter");
  await expect(page.getByText(/doesn't look like a web address/)).toBeVisible();

  // The real thing: the audio is fetched and becomes this notebook's recording.
  await box.fill(`${base}/keynote.wav`);
  await page.getByRole("button", { name: "Bring it in" }).click();
  await expect(
    page.getByRole("slider", { name: "Position in the recording" }).first(),
  ).toBeVisible({ timeout: 90_000 });
  const s = await load(page);
  expect(s.audio!.duration).toBeCloseTo(seconds, 0);
  expect(s.audio!.parts).toHaveLength(1);
  expect(s.link).toMatchObject({
    url: `${base}/keynote.wav`,
    title: "keynote",
  });
  // Named after the recording rather than the day, and it says where it came from.
  expect(s.title).toBe("keynote");
  expect(s.job.status).toBe("idle");
  await expect(
    page.getByRole("link", { name: /127\.0\.0\.1/ }),
  ).toHaveAttribute("href", `${base}/keynote.wav`);
  // A download has no clock of its own to line photos up against.
  expect(s.recordingStart).toBeNull();
  // No key in this test server, so weaving waits to be asked, as usual.
  await expect(page.getByText(/Weaving needs an OpenAI key/)).toBeVisible();

  // A notebook holds one recording: the link box is gone once it has one.
  await expect(
    page.getByRole("textbox", {
      name: "Link to a video, a recording or an article",
    }),
  ).toHaveCount(0);
});

test("a linked video gives up its slides, each at the second it came on screen", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "From a link" }).click();
  await expect(
    page.getByRole("checkbox", { name: "Pull the slides from the video" }),
  ).toBeChecked();
  const box = page.getByRole("textbox", {
    name: "Link to a video, a recording or an article",
  });
  await box.fill(`${base}/deck.mp4`);
  await box.press("Enter");
  await expect(page.locator(".photo-grid li")).toHaveCount(3, {
    timeout: 120_000,
  });
  await expect(page.getByText("3 taken from the video")).toBeVisible();
  const s = await load(page);
  expect(s.audio!.duration).toBeCloseTo(18, 0);
  expect(s.photos.map((p) => p.placement)).toEqual([
    { at: 0, source: "frame", reason: "" },
    { at: 5.5, source: "frame", reason: "" },
    { at: 11.5, source: "frame", reason: "" },
  ]);
  expect(s.photos[1].name).toBe("Slide at 0:05.jpg");
  // The video itself is not kept: only the sound and the frames.
  expect(s.audio!.parts).toHaveLength(1);
  expect(s.captureWarnings).toEqual([]);
  expect(s.job.status).toBe("idle");
  // A frame says where it came from, and stays put when the clocks are changed.
  await page.locator(".photo-grid li button").nth(1).click();
  await expect(page.getByText(/A frame from the video/)).toBeVisible();
  const token = (await (await page.request.get("/api/config")).json()).token;
  const moved = (await (
    await page.request.patch(`/api/sessions/${s.id}`, {
      data: { deviceOffset: 30 },
      headers: { "X-TalkWeave-Token": token },
    })
  ).json()) as Session;
  expect(moved.photos.map((p) => p.placement.at)).toEqual([0, 5.5, 11.5]);

  // Without the box ticked, the same link brings in the sound alone.
  await page.goto("/");
  await page.getByRole("button", { name: "From a link" }).click();
  await page
    .getByRole("checkbox", { name: "Pull the slides from the video" })
    .uncheck();
  await page
    .getByRole("textbox", {
      name: "Link to a video, a recording or an article",
    })
    .fill(`${base}/deck.mp4`);
  await page.getByRole("button", { name: "Bring it in" }).click();
  await expect(
    page.getByRole("slider", { name: "Position in the recording" }).first(),
  ).toBeVisible({ timeout: 90_000 });
  expect((await load(page)).photos).toHaveLength(0);
});

test("a page with only text becomes a brief, not a talk notebook", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "From a link" }).click();
  const box = page.getByRole("textbox", {
    name: "Link to a video, a recording or an article",
  });
  await box.fill(`${base}/essay`);
  await box.press("Enter");
  await expect(page.getByText(/A brief of/)).toBeVisible({ timeout: 60_000 });
  const s = await load(page);
  // Named after the page; the article's own text is kept, the chrome is not.
  expect(s.title).toBe("Evals before embeddings");
  expect(s.brief!.source).toMatchObject({
    url: `${base}/essay`,
    site: "The Weave Blog",
    author: "Ada Example",
  });
  expect(s.brief!.text).toContain("Paragraph 12: a golden set of 200 traces");
  expect(s.brief!.text).toContain("& it cost less");
  expect(s.brief!.text).not.toMatch(/never shown|Home page|Copyright/);
  expect(s.brief!.links).toHaveLength(12);
  expect(s.brief!.links[0]).toEqual({
    text: "the paper number 0",
    url: `${base}/paper-0`,
  });
  expect(s.audio).toBeUndefined();
  // No key in this test server: the text waits, and nothing was sent anywhere.
  expect(s.brief!.result).toBeUndefined();
  await expect(
    page.getByText(/Writing a brief needs an OpenAI key/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Write the brief" }),
  ).toBeDisabled();
  // Nothing of a talk notebook is on the page: no recorder, no photos, no player.
  await expect(
    page.getByRole("button", { name: /Start listening/ }),
  ).toHaveCount(0);
  await expect(page.getByText("Your photos")).toHaveCount(0);
  await page
    .getByRole("button", { name: "The text this is written from" })
    .click();
  await expect(page.locator(".brief-text")).toContainText("Paragraph 1:");
  // A brief can't be given a recording or photos, or be woven.
  const token = (await (await page.request.get("/api/config")).json()).token;
  for (const route of ["weave", "link"]) {
    const res = await page.request.post(`/api/sessions/${s.id}/${route}`, {
      data: { url: `${base}/keynote.wav` },
      headers: { "X-TalkWeave-Token": token },
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).error).toMatch(/brief of a page/);
  }
  // On the shelf it is marked as a brief, with where it came from.
  await page.getByRole("button", { name: "Notebooks" }).click();
  const card = page.locator(".notebooks li", {
    hasText: "Evals before embeddings",
  });
  await expect(card).toContainText("The Weave Blog");
  await expect(card).toContainText("Brief not written yet");

  // Text can be pasted instead, for a page that can't be fetched.
  await page.getByRole("button", { name: "From a link" }).click();
  await page
    .getByRole("button", { name: "Or paste an article's text" })
    .click();
  const area = page.getByRole("textbox", { name: "Text of the article" });
  await area.fill("Too short.");
  await expect(page.getByRole("button", { name: "Save it" })).toBeDisabled();
  await area.fill(
    "Pasted headline\n" + "A sentence of the pasted article. ".repeat(20),
  );
  await page.getByRole("button", { name: "Save it" }).click();
  await expect(page.getByText(/A brief of text you pasted/)).toBeVisible();
  const pasted = await load(page);
  expect(pasted.title).toBe("Pasted headline");
  expect(pasted.brief!.source.url).toBeNull();
});

test("a link can also be pasted into a notebook that has no recording yet", async ({
  page,
}) => {
  const token = (await (await page.request.get("/api/config")).json()).token;
  const empty = async () =>
    (
      (await (
        await page.request.post("/api/sessions", {
          data: { title: "My own name for it" },
          headers: { "X-TalkWeave-Token": token },
        })
      ).json()) as Session
    ).id;

  // An address nothing answers at: said plainly, and the notebook is untouched.
  await page.goto(`/#/s/${await empty()}`);
  const box = page.getByRole("textbox", {
    name: "Link to a video, a recording or an article",
  });
  await box.fill("http://127.0.0.1:9/talk.wav");
  await box.press("Enter");
  await expect(page.getByText(/Couldn't reach that page/)).toBeVisible({
    timeout: 60_000,
  });
  expect((await load(page)).link).toBeUndefined();

  await box.fill(`${base}/keynote.wav?session=2`);
  await box.press("Enter");
  await expect(
    page.getByRole("slider", { name: "Position in the recording" }).first(),
  ).toBeVisible({ timeout: 90_000 });
  const s = await load(page);
  expect(s.audio!.duration).toBeCloseTo(seconds, 0);
  // A name the attendee chose is not replaced by the recording's.
  expect(s.title).toBe("My own name for it");
});

test("a download can be stopped, and one that breaks says so", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "From a link" }).click();
  const first = page.getByRole("textbox", {
    name: "Link to a video, a recording or an article",
  });
  await first.fill(`${base}/endless.wav`);
  await first.press("Enter");
  const progress = page.getByRole("status", { name: "Weaving progress" });
  await expect(progress).toContainText("Bringing in the recording", {
    timeout: 60_000,
  });
  // Nothing else can be started on this notebook while it downloads.
  await expect(
    page.getByRole("button", { name: "Start listening" }),
  ).toHaveCount(0);
  await progress.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "The download was stopped.",
  );
  let s = await load(page);
  expect(s.job.status).toBe("cancelled");
  expect(s.audio).toBeUndefined();
  // Nothing half-downloaded is left behind in the notebook's folder.
  expect(
    fs
      .readdirSync(path.join(".test-data/browser", s.id))
      .filter((name) => name !== "session.json"),
  ).toEqual([]);

  // The link is still in the box to try again; a different one can go in instead.
  const box = page.getByRole("textbox", {
    name: "Link to a video, a recording or an article",
  });
  await expect(box).toHaveValue(`${base}/endless.wav`);
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await box.fill(`${base}/broken.wav`);
  await box.press("Enter");
  await expect(page.getByRole("alert")).toContainText(
    /couldn't be brought in|Couldn't reach that page/,
    { timeout: 120_000 },
  );
  s = await load(page);
  expect(s.job.status).toBe("error");
  expect(s.audio).toBeUndefined();
  // What yt-dlp printed never reaches the page.
  expect(s.job.error).not.toMatch(/ERROR|yt-dlp:|Traceback|127\.0\.0\.1/);

  // And the notebook is still good for a link that works.
  await box.fill(`${base}/keynote.wav?after=failures`);
  await box.press("Enter");
  await expect(
    page.getByRole("slider", { name: "Position in the recording" }).first(),
  ).toBeVisible({ timeout: 90_000 });
  expect((await load(page)).job.status).toBe("idle");
});
