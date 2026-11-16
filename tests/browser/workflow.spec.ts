import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { unzipSync } from "fflate";

test("the woven notebook reads, plays, edits, persists and exports to a page that works offline", async ({
  page,
  browser,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { name: /Listen now/ })).toBeVisible();
  await page.getByRole("button", { name: "See a sample notebook" }).click();

  // Notes open first: one section per talk, photos inside the talk they were taken in.
  const talks = page.getByRole("article");
  await expect(talks).toHaveCount(2);
  const first = talks.nth(0);
  const second = talks.nth(1);
  await expect(first.getByRole("heading", { level: 3 })).toHaveText(
    "Evals before vibes",
  );
  await expect(second.getByRole("heading", { level: 3 })).toHaveText(
    "Retrieval that doesn't lie",
  );
  await expect(first.locator("figure")).toHaveCount(2);
  await expect(second.locator("figure")).toHaveCount(2);
  await expect(first.locator("figure").first()).toContainText("taken at 0:12");
  // The slide with no camera timestamp says how it got there.
  await expect(second.locator("figure").last()).toContainText(
    "matched to 2:04",
  );
  await expect(
    page.getByRole("navigation", { name: "Talks" }).getByRole("link"),
  ).toHaveCount(2);
  await page.screenshot({
    path: testInfo.outputPath("notes.png"),
    fullPage: true,
  });

  // A timestamp plays the recording from that moment.
  await first.getByRole("button", { name: "Play from 0:29" }).click();
  const player = page.getByRole("region", { name: "Recording player" });
  await expect(player.getByRole("button", { name: "Pause" })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => document.querySelector("audio")!.currentTime),
    )
    .toBeGreaterThan(29);
  await player.getByRole("button", { name: "Pause" }).click();

  // Search narrows to the talk that mentions it.
  await page.getByLabel("Search these notes").fill("reranker");
  await expect(talks).toHaveCount(1);
  await expect(talks.first().locator("mark").first()).toHaveText(/reranker/i);
  await page.getByLabel("Search these notes").fill("pizza");
  await expect(
    page.getByText("Nothing in the notes matches “pizza”."),
  ).toBeVisible();
  await page.getByRole("button", { name: "Clear search" }).click();
  await expect(talks).toHaveCount(2);

  // Personal notes save by themselves; generated notes can be corrected.
  const hostile =
    "Ask Priya for the rubric. <script>window.hostile=true</script>";
  await page.getByLabel("My notes").first().fill(hostile);
  await page.getByLabel("My notes").first().blur();
  await expect(first.getByText("Saved")).toBeVisible();
  await first.getByRole("button", { name: "Edit Evals before vibes" }).click();
  await page.getByLabel("Talk title").fill("Evals before vibes (edited)");
  await page
    .getByLabel("Takeaways, one per line")
    .fill("Write the golden set first\nScore every change");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(first.getByRole("heading", { level: 3 })).toHaveText(
    "Evals before vibes (edited)",
  );
  await expect(first.getByText("edited by you")).toBeVisible();
  await expect(
    first.getByRole("region", { name: "Takeaways" }).getByRole("listitem"),
  ).toHaveCount(2);

  // The transcript sits alongside, follows playback, and can be corrected.
  await page.getByRole("button", { name: "Transcript" }).click();
  const transcript = page.getByRole("complementary", { name: "Transcript" });
  await expect(transcript.locator(".photo-line")).toHaveCount(4);
  await expect(transcript.getByText("You flagged this moment")).toBeVisible();
  await page.getByLabel("Search the transcript").fill("golden set");
  await expect(transcript.locator(".line")).toHaveCount(1);
  await transcript.getByRole("button", { name: "Correct this line" }).click();
  await transcript
    .getByRole("textbox", { name: "Correct this line" })
    .fill("So start with a golden set of fifty real inputs.");
  await transcript.getByRole("button", { name: "Save" }).click();
  await expect(transcript.getByText("corrected")).toBeVisible();
  await page.getByRole("button", { name: "Close transcript" }).click();

  // A photo opens large, with where it sits and why.
  await first.locator("figure").first().getByRole("button").click();
  const viewer = page.getByRole("dialog");
  await expect(viewer).toContainText("0:12 into the recording");
  await expect(
    viewer.getByRole("button", { name: "Remove this photo" }),
  ).toHaveCount(0);
  await viewer.getByRole("button", { name: "Next photo" }).click();
  await expect(viewer).toContainText("0:41 into the recording");
  await page.keyboard.press("Escape");
  await expect(viewer).toHaveCount(0);

  // The other view shows the raw material on one timeline.
  await page.getByRole("tab", { name: /Recording/ }).click();
  await expect(page.locator(".pin")).toHaveCount(4);
  await expect(page.getByText("3 placed by the time taken")).toBeVisible();
  await expect(page.getByText("1 matched by what it shows")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("sources.png"),
    fullPage: true,
  });

  // Everything is still there after a reload.
  await page.reload();
  await expect(talks.first().getByRole("heading", { level: 3 })).toHaveText(
    "Evals before vibes (edited)",
  );
  await expect(page.getByLabel("My notes").first()).toHaveValue(hostile);

  // Export: one self-contained page…
  const [htmlDownload] = await Promise.all([
    page.waitForEvent("download"),
    page
      .getByRole("button", { name: "Export" })
      .click()
      .then(() => page.getByRole("menuitem", { name: /One web page/ }).click()),
  ]);
  const htmlPath = testInfo.outputPath("notes.html");
  await htmlDownload.saveAs(htmlPath);
  // …and a zip with the recording next to it.
  const [zipDownload] = await Promise.all([
    page.waitForEvent("download"),
    page
      .getByRole("button", { name: "Export" })
      .click()
      .then(() =>
        page.getByRole("menuitem", { name: /with the recording/ }).click(),
      ),
  ]);
  const zipPath = testInfo.outputPath("notes.zip");
  await zipDownload.saveAs(zipPath);
  const archive = unzipSync(await fs.readFile(zipPath));
  expect(Object.keys(archive).sort()).toEqual([
    "README.txt",
    "audio.wav",
    "index.html",
    "manifest.json",
  ]);
  const bundle = testInfo.outputPath("bundle");
  await fs.mkdir(bundle, { recursive: true });
  for (const [name, bytes] of Object.entries(archive))
    await fs.writeFile(path.join(bundle, name), bytes);

  // Open both with the network off: nothing may be fetched, nothing may run.
  const offline = await browser.newContext({ offline: true });
  for (const file of [htmlPath, path.join(bundle, "index.html")]) {
    const view = await offline.newPage();
    const requests: string[] = [];
    view.on("request", (r) => {
      if (!r.url().startsWith("file:") && !r.url().startsWith("data:"))
        requests.push(r.url());
    });
    await view.goto("file://" + file);
    await expect(view.getByRole("heading", { level: 1 })).toHaveText(
      "Sample: AI lightning talks",
    );
    await expect(
      view.getByRole("heading", { name: "Evals before vibes (edited)" }),
    ).toBeVisible();
    await expect(view.getByText("Ask Priya for the rubric.")).toBeVisible();
    await expect(
      view.getByText("So start with a golden set of fifty real inputs."),
    ).toBeAttached();
    expect(await view.locator("img").count()).toBe(4);
    expect(
      await view.evaluate(() =>
        [...document.images].every((i) => i.complete && i.naturalWidth > 0),
      ),
    ).toBe(true);
    expect(
      await view.evaluate(() => (window as { hostile?: boolean }).hostile),
    ).toBeUndefined();
    expect(await view.locator("audio").count()).toBe(file === htmlPath ? 0 : 1);
    expect(requests).toEqual([]);
    await view.close();
  }
  await offline.close();
  expect(errors).toEqual([]);
});

test("the sample opens only once, a missing notebook explains itself, and notebooks can be deleted", async ({
  page,
}) => {
  await page.goto("/");
  await page.getByRole("button", { name: "See a sample notebook" }).click();
  await expect(page.getByRole("article")).toHaveCount(2);
  // Asking for the sample twice opens the same one.
  await page.getByRole("button", { name: "Notebooks" }).click();
  await expect(
    page
      .locator(".notebooks li")
      .filter({ hasText: "Sample: AI lightning talks" }),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "See a sample notebook" }).click();
  await expect(page.getByRole("article")).toHaveCount(2);
  await page.getByRole("button", { name: "Notebooks" }).click();
  await expect(
    page
      .locator(".notebooks li")
      .filter({ hasText: "Sample: AI lightning talks" }),
  ).toHaveCount(1);
  const card = page
    .locator(".notebooks li")
    .filter({ hasText: "Sample: AI lightning talks" });
  await expect(card).toContainText("2 talks");
  await expect(card).toContainText("4 photos");

  // An address that no longer exists explains itself.
  await page.goto("/#/s/00000000-0000-4000-8000-000000000000");
  await expect(
    page.getByRole("heading", { name: "This notebook isn't here" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Back to your notebooks" }).click();

  await card.getByRole("link").click();
  page.once("dialog", (d) => void d.accept());
  await page.getByRole("button", { name: "Delete this notebook" }).click();
  await expect(page.getByRole("heading", { name: /Listen now/ })).toBeVisible();
  await expect(
    page
      .locator(".notebooks li")
      .filter({ hasText: "Sample: AI lightning talks" }),
  ).toHaveCount(0);
});
