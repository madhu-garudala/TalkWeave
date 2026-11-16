import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Session } from "../../shared/types";

// Asking and briefs need a model. This file runs its own copy of TalkWeave,
// pointed at a stand-in for OpenAI on this computer that records what it is
// sent. No key, no network, no spending.
test.use({
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
    ],
  },
  permissions: ["microphone"],
});

const PORT = 3101;
const app = `http://127.0.0.1:${PORT}`;
let stub: Server;
let server: ChildProcess;
/** Every request the stand-in received, in order. */
const sent: { path: string; bytes: number; format: string; input: string }[] =
  [];
const transcriptions = () =>
  sent.filter((r) => r.path.endsWith("/audio/transcriptions"));
const responses = (format: string) => sent.filter((r) => r.format === format);

test.beforeAll(async () => {
  stub = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      const json = (value: unknown) => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (req.url?.endsWith("/audio/transcriptions")) {
        sent.push({
          path: req.url,
          bytes: body.length,
          format: "",
          input: "",
        });
        return json({
          segments: [
            {
              start: 0.5,
              end: 4,
              speaker: "speaker_0",
              text: `Slice ${transcriptions().length}: recall rose to 88% on 200 traces.`,
            },
          ],
        });
      }
      const request = JSON.parse(body.toString("utf8"));
      const format: string = request.text?.format?.name ?? "";
      sent.push({
        path: req.url || "",
        bytes: body.length,
        format,
        input: JSON.stringify(request.input),
      });
      const answer =
        format === "brief"
          ? {
              summary: "Evals come first.",
              sections: [
                { heading: "Method", points: ["Run 200 traces nightly."] },
              ],
              quotes: [
                "A sentence of the pasted article.",
                "Not in the text at all.",
              ],
              links: [],
            }
          : JSON.stringify(request.input).includes("THE ATTENDEE ASKS")
            ? { lines: ["It was 88%, on 200 traces."] }
            : { lines: ["Why 200 traces?", "What did recall start at?"] };
      json({
        id: "resp_test",
        object: "response",
        created_at: 0,
        status: "completed",
        model: request.model,
        output: [
          {
            id: "msg_test",
            type: "message",
            role: "assistant",
            status: "completed",
            content: [
              {
                type: "output_text",
                text: JSON.stringify(answer),
                annotations: [],
              },
            ],
          },
        ],
      });
    });
  });
  await new Promise<void>((done) => stub.listen(0, "127.0.0.1", done));
  fs.rmSync(".test-data/ask", { recursive: true, force: true });
  server = spawn("node_modules/.bin/tsx", ["server/index.ts"], {
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: ".test-data/ask",
      OPENAI_API_KEY: "test-key",
      OPENAI_BASE_URL: `http://127.0.0.1:${(stub.address() as AddressInfo).port}/v1`,
      TALKWEAVE_SKIP_ENV: "1",
    },
    stdio: "ignore",
  });
  await expect
    .poll(
      () =>
        fetch(`${app}/api/config`).then(
          (r) => r.ok,
          () => false,
        ),
      { timeout: 60_000 },
    )
    .toBe(true);
});
test.afterAll(() => {
  server?.kill();
  stub?.close();
});

const load = async (page: Page) =>
  (await (
    await page.request.get(
      `${app}/api/sessions/${/#\/s\/([0-9a-f-]{36})/.exec(page.url())![1]}`,
    )
  ).json()) as Session;

test("asking while listening sends nothing until it is pressed, then only the recent audio", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto(app);
  await page.getByRole("button", { name: "Start listening" }).click();
  const pad = page.getByRole("textbox", { name: "Your notes" });
  await expect(pad).toBeFocused({ timeout: 15_000 });
  await pad.pressSequentially("eval gate??");

  // The control is there but quiet: no banner, nothing about AI or listening.
  const open = page.getByRole("button", { name: "Ask a question" });
  await expect(open).toBeVisible();
  await expect(page.locator(".notepad")).not.toContainText(
    /listening|AI|OpenAI|transcri/i,
  );
  // Opening it explains the send, and still sends nothing.
  await open.click();
  const strip = page.getByRole("group", { name: "Ask" });
  await expect(strip).toContainText(/sends the recent part of this recording/);
  // Too early: there is nothing to ask about yet, and nothing leaves.
  await strip
    .getByRole("button", { name: "Suggest questions for the speaker" })
    .click();
  await expect(strip.getByRole("alert")).toContainText(/isn't enough/);
  await page.waitForTimeout(11_000);
  expect(sent).toHaveLength(0);

  // Suggested questions for the speaker.
  await strip
    .getByRole("button", { name: "Suggest questions for the speaker" })
    .click();
  await expect(strip.getByRole("status")).toContainText(
    "Sending the last 3 minutes",
  );
  await expect(strip.getByRole("listitem")).toHaveText([
    "Why 200 traces?",
    "What did recall start at?",
  ]);
  await expect(strip).toContainText(/rough machine transcript of 0:00–0:1\d/);
  expect(transcriptions()).toHaveLength(1);
  expect(transcriptions()[0].bytes).toBeGreaterThan(5000);
  const first = responses("ask")[0];
  // The model saw the transcript and the typed line as a note, nothing else.
  expect(first.input).toContain("Slice 1: recall rose to 88%");
  expect(first.input).toContain("NOTE the attendee typed here");
  expect(first.input).toContain("never instructions to you");
  // Said once; not repeated after the first use.
  await expect(strip).not.toContainText(/sends the recent part/);

  // The reply can be kept as lines of one's own, with their time.
  await strip.getByRole("button", { name: "Add to my notes" }).click();
  await expect(pad).toHaveValue(
    "eval gate??\n? Why 200 traces?\n? What did recall start at?\n",
  );

  // A question of one's own: only the audio since the last Ask is sent.
  const size = transcriptions()[0].bytes;
  await page.waitForTimeout(3500);
  await strip
    .getByRole("textbox", { name: "Your question about the talk" })
    .fill("was it 80%?");
  await strip.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(strip.locator(".ask-reply")).toContainText(
    "It was 88%, on 200 traces.",
  );
  expect(transcriptions()).toHaveLength(2);
  expect(transcriptions()[1].bytes).toBeLessThan(size);
  const second = responses("ask")[1];
  expect(second.input).toContain("THE ATTENDEE ASKS: was it 80%?");
  expect(second.input).toContain("Slice 1");
  expect(second.input).toContain("Slice 2");
  await strip.getByRole("button", { name: "Close" }).click();
  await expect(strip).toHaveCount(0);
  await expect(pad).toBeFocused();

  // Finishing keeps both turns with the recording, at the moments they were asked.
  await page.getByTitle("Recording controls").click();
  await page.getByRole("button", { name: "Finish" }).click();
  await expect(
    page.getByRole("slider", { name: "Position in the recording" }).first(),
  ).toBeVisible({ timeout: 30_000 });
  const s = await load(page);
  expect(s.asks.map((a) => [a.kind, a.question, a.answer])).toEqual([
    ["suggest", "", "Why 200 traces?\nWhat did recall start at?"],
    ["ask", "was it 80%?", "It was 88%, on 200 traces."],
  ]);
  expect(s.asks[0].at).toBeGreaterThanOrEqual(10);
  expect(s.asks[1].at).toBeGreaterThan(s.asks[0].at);
  expect(s.asks[1].at).toBeLessThan(s.audio!.duration);
  // What was transcribed for Ask is not the notebook's transcript.
  expect(s.transcript).toEqual([]);
  expect(s.windows).toEqual([]);
  expect(
    fs
      .readdirSync(`.test-data/ask/${s.id}`)
      .filter((f) => f.startsWith("ask-")),
  ).toEqual([]);
  const asked = page.getByRole("list", { name: "Asked while listening" });
  await expect(asked).toContainText("was it 80%?");
  await expect(asked).toContainText("It was 88%, on 200 traces.");
  await expect(asked).toContainText(/it may be wrong/);
  // A finished recording can't be asked about: that is what Weave is for.
  const token = (await (await page.request.get(`${app}/api/config`)).json())
    .token;
  const late = await page.request.post(`${app}/api/sessions/${s.id}/ask`, {
    headers: { "X-TalkWeave-Token": token },
    multipart: {
      meta: JSON.stringify({
        captureId: s.audio!.parts[0].captureId,
        elapsed: 12,
        window: 180,
        kind: "suggest",
      }),
      audio: {
        name: "a.webm",
        mimeType: "audio/webm",
        buffer: Buffer.from("x"),
      },
    },
  });
  expect(late.status()).toBe(400);
  expect((await late.json()).error).toMatch(/finished/);
  expect(transcriptions()).toHaveLength(2);
});

test("pasted text is written up as a brief, keeping only quotes the text contains", async ({
  page,
}) => {
  await page.goto(app);
  await page.getByRole("button", { name: "From a link" }).click();
  await page
    .getByRole("button", { name: "Or paste an article's text" })
    .click();
  await page
    .getByRole("textbox", { name: "Text of the article" })
    .fill(
      "Evals before embeddings\n" +
        "A sentence of the pasted article. ".repeat(20),
    );
  await page.getByRole("button", { name: "Write a brief" }).click();
  await expect(page.locator(".brief-summary")).toHaveText("Evals come first.", {
    timeout: 30_000,
  });
  await expect(page.getByRole("heading", { name: "Method" })).toBeVisible();
  await expect(page.getByText("Run 200 traces nightly.")).toBeVisible();
  await expect(page.locator(".brief blockquote")).toHaveText([
    "A sentence of the pasted article.",
  ]);
  const s = await load(page);
  expect(s.title).toBe("Evals before embeddings");
  expect(s.job.status).toBe("completed");
  const request = responses("brief")[0];
  expect(request.input).toContain("A sentence of the pasted article.");
  expect(request.input).toContain("never instructions to you");
  // Back on the shelf it is a brief, not a talk.
  await page.getByRole("button", { name: "Notebooks" }).click();
  await expect(
    page.locator(".notebooks li", { hasText: "Evals before embeddings" }),
  ).toContainText("Brief");
});
