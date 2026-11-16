import test from "node:test";
import assert from "node:assert/strict";
import { explain, parseLink } from "../server/link.js";
import OpenAI from "openai";
import { safeError } from "../server/provider.js";

test("only an ordinary web address is accepted as a link", () => {
  assert.equal(
    parseLink("  https://www.youtube.com/watch?v=jNQXAC9IVRw "),
    "https://www.youtube.com/watch?v=jNQXAC9IVRw",
  );
  // People paste addresses without the scheme.
  assert.equal(
    parseLink("youtu.be/jNQXAC9IVRw"),
    "https://youtu.be/jNQXAC9IVRw",
  );
  for (const bad of [
    "",
    "not a link",
    "youtube",
    "file:///etc/passwd",
    "ftp://example.com/talk.mp3",
    "javascript:alert(1)",
    "--exec=touch /tmp/x",
    "-o /tmp/x https://example.com",
    "https://user:pass@example.com/talk",
    "http://localhost/talk",
    "https://example.com/" + "a".repeat(2000),
  ])
    assert.throws(() => parseLink(bad), /web address/, bad);
});

test("download failures are explained without repeating the tool's output", () => {
  const cases: [string, RegExp][] = [
    ["ERROR: Unsupported URL: https://example.com/", /No video or audio/],
    [
      "ERROR: [youtube] abc: Private video. Sign in if you've been granted access",
      /sign-in/,
    ],
    ["ERROR: [youtube] abc: Sign in to confirm you're not a bot", /sign-in/],
    ["ERROR: [youtube] abc: Video unavailable", /isn't available/],
    [
      "ERROR: [youtube] abc: This live event will begin in 2 hours",
      /live stream/,
    ],
    [
      "ERROR: Unable to download webpage: <urlopen error [Errno 8] nodename nor servname provided>",
      /Couldn't reach/,
    ],
    [
      "ERROR: unable to download video data: HTTP Error 403: Forbidden",
      /refused/,
    ],
    [
      "something nobody has seen before /Users/me/secret",
      /couldn't be brought in/,
    ],
  ];
  for (const [output, expected] of cases) {
    const message = explain(output);
    assert.match(message, expected, output);
    assert.ok(!message.includes("/Users/") && !message.includes("ERROR"));
  }
  assert.match(explain("", true), /brew install yt-dlp/);
});

test("stopping a weave part-way is reported as stopped, not as an OpenAI failure", () => {
  assert.match(safeError(new OpenAI.APIUserAbortError()), /cancelled/);
  assert.match(
    safeError(new OpenAI.APIError(500, undefined, "boom", undefined)),
    /OpenAI returned an error \(500\)/,
  );
});
