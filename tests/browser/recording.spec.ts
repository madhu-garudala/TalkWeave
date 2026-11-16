import { test, expect, type Page } from "@playwright/test";
import { slidePhoto } from "../../scripts/synthetic";
import type { Session } from "../../shared/types";

// Chrome's built-in fake microphone: a steady beep, no real audio device.
test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  },
  permissions: ["microphone"],
});

const sessionId = (page: Page) => /#\/s\/([0-9a-f-]{36})/.exec(page.url())![1];
const load = async (page: Page) =>
  (await (
    await page.request.get(`/api/sessions/${sessionId(page)}`)
  ).json()) as Session;
const recorded = (page: Page) =>
  page.getByRole("slider", { name: "Position in the recording" }).first();
/** The one sign of recording on the page: a small button. It opens the controls. */
const recButton = (page: Page) =>
  page.getByRole("button", { name: "Recording", exact: true });
const controls = (page: Page) =>
  page.getByRole("group", { name: "Recording controls" });
const openControls = async (page: Page) => {
  if (!(await controls(page).isVisible()))
    await page.getByTitle("Recording controls").click();
  await expect(controls(page)).toBeVisible();
};
const clockSeconds = async (page: Page) => {
  await openControls(page);
  const [m, s] = (
    (await page.getByLabel("Time recorded").textContent()) || "0:00"
  )
    .split(":")
    .map(Number);
  return m * 60 + s;
};
const photo = (name: string, buffer: Buffer) => ({
  name,
  mimeType: "image/jpeg",
  buffer,
});
const slide = (title: string, takenAt?: number) =>
  slidePhoto({ title, lines: ["A line of text"] }, takenAt);

test("one press starts listening; it keeps going in the background and saves itself", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page.getByRole("button", { name: "Start listening" }).click();

  // No title to type, no second button: it is already recording, and the
  // page is a notepad with the cursor in it.
  await expect(recButton(page)).toBeVisible();
  const pad = page.getByRole("textbox", { name: "Your notes" });
  await expect(pad).toBeFocused();
  // Nothing on the page announces a recording: no clock, no meter, no
  // "listening", and the tab title stays as it was. Only the small button.
  await expect(page.getByLabel("Time recorded")).toHaveCount(0);
  await expect(page.getByRole("meter")).toHaveCount(0);
  // The notepad covers the whole window, so nothing behind it shows through.
  expect(
    await page.evaluate(() =>
      [0.01, 0.5, 0.99].flatMap((x) =>
        [0.01, 0.5, 0.99].map(
          (y) =>
            !!document
              .elementFromPoint(innerWidth * x, innerHeight * y)
              ?.closest(".notepad"),
        ),
      ),
    ),
  ).not.toContain(false);
  const sheet = page.locator(".notepad");
  await expect(sheet).not.toContainText(/listening/i);
  expect((await sheet.innerText()).match(/record/gi)).toEqual(["Record"]);
  expect(await page.title()).not.toMatch(/\d:\d\d|●|record|listen/i);
  const button = (await recButton(page).boundingBox())!;
  expect(button.height).toBeLessThanOrEqual(24);
  expect(button.width).toBeLessThanOrEqual(96);

  // The clock and the level are one click away, for the person at the keyboard.
  await expect.poll(() => clockSeconds(page)).toBeGreaterThanOrEqual(1);
  await expect
    .poll(() => page.getByRole("meter").getAttribute("aria-valuenow"))
    .not.toBe("0");
  // Typing closes nothing and loses nothing; clicking the page puts the controls away.
  await pad.click();
  await expect(controls(page)).toBeHidden();
  await pad.pressSequentially("quantize to 4 bits");
  await pad.press("Enter");
  const firstLineBy = await clockSeconds(page);
  await pad.click();

  // Switching to another tab or app must not stop it.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      value: "hidden",
      configurable: true,
    });
    Object.defineProperty(document, "hidden", {
      value: true,
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  const hiddenAt = await clockSeconds(page);
  await expect
    .poll(() => clockSeconds(page))
    .toBeGreaterThanOrEqual(hiddenAt + 2);
  await expect(recButton(page)).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", {
      value: "visible",
      configurable: true,
    });
    Object.defineProperty(document, "hidden", {
      value: false,
      configurable: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });

  await openControls(page);
  await page.getByRole("button", { name: /Flag this moment/ }).click();
  await expect(
    page.getByRole("button", { name: /Flag this moment/ }),
  ).toContainText("1");

  // A pause is a gap in the recording, not lost time.
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(
    page.getByRole("button", { name: "Paused", exact: true }),
  ).toBeVisible();
  const pausedAt = await clockSeconds(page);
  await page.waitForTimeout(1300);
  expect(await clockSeconds(page)).toBe(pausedAt);
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(recButton(page)).toBeVisible();

  // A second line, written later, is kept with its own moment.
  await expect
    .poll(() => clockSeconds(page))
    .toBeGreaterThanOrEqual(pausedAt + 1);
  const secondLineFrom = await clockSeconds(page);
  await pad.click();
  await pad.pressSequentially("ask about evals");

  // Dimmed, the screen shows no words about recording at all.
  await openControls(page);
  await page.getByRole("button", { name: "Dim the screen" }).click();
  const dimmed = page.getByRole("button", { name: "Leave dimmed screen" });
  await expect(dimmed).toBeVisible();
  await expect(dimmed).not.toContainText(/listen|record|\d:\d\d/i);
  await dimmed.click();
  // Back on the notepad with the cursor where it was.
  await expect(pad).toBeFocused();
  await expect(pad).toHaveValue("quantize to 4 bits\nask about evals");
  await expect
    .poll(() => clockSeconds(page))
    .toBeGreaterThanOrEqual(pausedAt + 2);

  // Finishing saves by itself.
  await openControls(page);
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(recorded(page)).toBeVisible({ timeout: 30_000 });
  let s = await load(page);
  expect(s.audio!.duration).toBeGreaterThan(4);
  expect(s.startSource).toBe("capture");
  expect(s.recordingSegments).toHaveLength(2);
  expect(s.marks).toHaveLength(1);
  // What was typed is kept, each line at the moment it was begun.
  expect(s.typed.map((n) => n.text)).toEqual([
    "quantize to 4 bits",
    "ask about evals",
  ]);
  expect(s.typed[0].at).toBeLessThanOrEqual(firstLineBy + 1);
  expect(s.typed[1].at).toBeGreaterThanOrEqual(secondLineFrom);
  expect(s.typed[1].at).toBeLessThan(s.audio!.duration);
  await expect(
    page.getByRole("list", { name: "Typed while listening" }),
  ).toContainText("ask about evals");
  expect(s.audio!.peaks.length).toBeGreaterThan(50);
  expect(s.captureWarnings).toEqual([]);
  // The stretch after the pause starts later on the wall clock than it does in the audio.
  const [first, second] = s.recordingSegments;
  expect(second.mediaStart).toBeCloseTo(first.mediaEnd, 1);
  expect(
    Date.parse(second.wallStart) - Date.parse(first.wallEnd),
  ).toBeGreaterThan(1000);

  // Photos find their place from the time they were taken.
  const start = Math.ceil(Date.parse(s.recordingStart!) / 1000) * 1000;
  await page
    .getByLabel("Photo files")
    .setInputFiles([
      photo("IMG_0002.jpg", await slide("Second slide", start + 2000)),
      photo("IMG_0001.jpg", await slide("First slide", start + 1000)),
      photo("screenshot.jpg", await slide("A screenshot")),
      photo(
        "IMG_0000.jpg",
        await slide("The venue, an hour earlier", start - 3600_000),
      ),
    ]);
  const grid = page.locator(".photo-grid li");
  await expect(grid).toHaveCount(4);
  s = await load(page);
  const at = (name: string) => s.photos.find((p) => p.name === name)!.placement;
  expect(at("IMG_0001.jpg").at).toBeCloseTo(
    (start + 1000 - Date.parse(s.recordingStart!)) / 1000,
    1,
  );
  expect(at("IMG_0002.jpg").at).toBeCloseTo(
    (start + 2000 - Date.parse(s.recordingStart!)) / 1000,
    1,
  );
  expect(at("screenshot.jpg")).toMatchObject({ at: null, reason: "no-time" });
  expect(at("IMG_0000.jpg")).toMatchObject({ at: null, reason: "before" });
  // Shown in the order taken, whatever order they were added in.
  await expect(grid.nth(0)).toContainText("Before");
  await expect(grid.nth(1)).toContainText("0:0");
  await expect(grid.nth(3)).toContainText("No time");
  await expect(page.getByText("2 placed by the time taken")).toBeVisible();
  await expect(page.locator(".pin")).toHaveCount(2);

  // The same photo twice is refused without disturbing the rest.
  await page
    .getByLabel("Photo files")
    .setInputFiles([photo("again.jpg", await slide("A screenshot"))]);
  await expect(page.getByText(/again\.jpg: Already added/)).toBeVisible();
  await expect(grid).toHaveCount(4);

  // A photo with no timestamp can be put in place by ear.
  await grid.nth(3).getByRole("button").click();
  const viewer = page.getByRole("dialog");
  await expect(viewer).toContainText("carries no capture time");
  await viewer.getByRole("button", { name: /Put this photo at 0:00/ }).click();
  await expect(viewer).toContainText("You placed this at 0:00.");
  page.once("dialog", (d) => void d.accept());
  await viewer.getByRole("button", { name: "Remove this photo" }).click();
  await expect(grid).toHaveCount(3);
  await page.keyboard.press("Escape");

  // Everything survives a reload, and the address leads back here.
  await page.reload();
  await expect(recorded(page)).toBeVisible();
  await expect(grid).toHaveCount(3);
  // No key is configured in this test server: weaving says so instead of failing.
  await expect(
    page.getByRole("button", { name: "Weave my notes" }),
  ).toBeDisabled();
  await expect(page.getByText(/Weaving needs an OpenAI key/)).toBeVisible();
  expect(errors).toEqual([]);
});

test("closing or reloading the page mid-recording loses nothing", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start listening" }).click();
  await expect(recButton(page)).toBeVisible();
  await page
    .getByRole("textbox", { name: "Your notes" })
    .pressSequentially("typed before the page went away");
  await expect
    .poll(() => clockSeconds(page), { timeout: 15_000 })
    .toBeGreaterThanOrEqual(3);
  page.on("dialog", (d) => void d.accept());
  await page.reload();
  // The audio captured so far is found in the browser and saved to the notebook.
  await expect(recorded(page)).toBeVisible({ timeout: 30_000 });
  const s = await load(page);
  expect(s.audio!.duration).toBeGreaterThan(2);
  expect(s.audio!.parts).toHaveLength(1);
  expect(s.typed.map((n) => n.text)).toEqual([
    "typed before the page went away",
  ]);

  // "Listen some more" adds to the same recording rather than replacing it.
  await page.getByRole("button", { name: "Listen some more" }).click();
  await expect(recButton(page)).toBeVisible();
  await page
    .getByRole("textbox", { name: "Your notes" })
    .pressSequentially("typed in the second part");
  await expect.poll(() => clockSeconds(page)).toBeGreaterThanOrEqual(2);
  await page.getByRole("button", { name: "Finish" }).click();
  await expect
    .poll(async () => (await load(page)).audio!.parts.length, {
      timeout: 30_000,
    })
    .toBe(2);
  const joined = await load(page);
  expect(joined.audio!.duration).toBeGreaterThan(s.audio!.duration + 1.5);
  expect(joined.recordingSegments.length).toBeGreaterThanOrEqual(2);
  // Lines typed in the second part sit after the first part's audio.
  expect(joined.typed).toHaveLength(2);
  expect(joined.typed[1].text).toBe("typed in the second part");
  expect(joined.typed[1].at).toBeGreaterThanOrEqual(s.audio!.duration);
  expect(joined.recordingSegments.at(-1)!.mediaEnd).toBeCloseTo(
    joined.audio!.duration,
    0,
  );

  // Back on the home page the notebook is listed with what it holds.
  await page.getByRole("button", { name: "Notebooks" }).click();
  await expect(page.locator(".notebooks li").first()).toContainText(
    "Ready to weave",
  );
});

test("a second tab on the same notebook leaves a recording in progress alone", async ({
  page,
  context,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Start listening" }).click();
  await expect(recButton(page)).toBeVisible();
  await expect
    .poll(() => clockSeconds(page), { timeout: 15_000 })
    .toBeGreaterThanOrEqual(3);
  // The same notebook, opened again while the first tab is still recording.
  const second = await context.newPage();
  await second.goto(page.url());
  await expect(second.getByText(/open in another tab/)).toBeVisible({
    timeout: 15_000,
  });
  await second.waitForTimeout(2000);
  // The second tab did not save the half-made recording as its own.
  expect((await load(page)).audio).toBeFalsy();
  await expect
    .poll(() => clockSeconds(page), { timeout: 15_000 })
    .toBeGreaterThanOrEqual(7);
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(recorded(page)).toBeVisible({ timeout: 30_000 });
  const s = await load(page);
  expect(s.audio!.parts).toHaveLength(1);
  expect(s.audio!.duration).toBeGreaterThan(6);
  await second.close();
});

test("a recording made elsewhere can be brought in and lined up with photos", async ({
  page,
}) => {
  // Five seconds of silence in a WAV: no timestamp inside, like most exports.
  const seconds = 5;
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

  await page.goto("/");
  await page.getByLabel("Recording file").setInputFiles({
    name: "voice-memo.wav",
    mimeType: "audio/wav",
    buffer: wav,
  });
  await expect(recorded(page)).toBeVisible({ timeout: 30_000 });
  expect((await load(page)).startSource).toBeNull();

  const taken = new Date(2026, 4, 12, 19, 30, 3).getTime();
  await page
    .getByLabel("Photo files")
    .setInputFiles([photo("IMG_1.jpg", await slide("Only slide", taken))]);
  await expect(page.locator(".photo-grid li")).toHaveCount(1);
  // Nothing says when the recording began, so the app asks instead of guessing.
  await expect(page.getByText("When did this recording start?")).toBeVisible();
  await expect(page.locator(".photo-grid li")).toContainText("Unplaced");
  await page.getByLabel("Recording start time").fill("2026-05-12T19:30:00");
  await page.getByRole("button", { name: "Set start" }).click();
  await expect(page.locator(".photo-grid li")).toContainText("0:03");

  // If the phone's clock was off, one photo lined up by ear corrects them all.
  await page.locator(".photo-grid li").getByRole("button").click();
  const viewer = page.getByRole("dialog");
  await expect(viewer).toContainText("0:03 into the recording");
  await viewer.getByRole("slider").press("Home");
  await viewer
    .getByRole("button", { name: "Shift all photos to match" })
    .click();
  await expect(viewer).toContainText("0:00 into the recording");
  const s = await load(page);
  expect(s.deviceOffset).toBe(-3);
  expect(s.photos[0].placement).toMatchObject({ at: 0, source: "clock" });
  await page.keyboard.press("Escape");

  // The automatic name can be replaced with a real one.
  await page.getByTitle("Rename this notebook").click();
  await page.getByLabel("Notebook name").fill("Voice memo from the May meetup");
  await page.getByLabel("Notebook name").press("Enter");
  await page.getByRole("button", { name: "Notebooks" }).click();
  await expect(
    page
      .locator(".notebooks li")
      .filter({ hasText: "Voice memo from the May meetup" })
      .first(),
  ).toContainText("1 photo");
});
