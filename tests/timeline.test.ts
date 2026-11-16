import { test } from "node:test";
import assert from "node:assert/strict";
import {
  captureInstant,
  fitIntervals,
  mediaAt,
  placePhoto,
  validateSegments,
  wallAt,
} from "../shared/timeline.js";
import { clock } from "../shared/types.js";
import type { Photo, RecordingSegment } from "../shared/types.js";

const iso = (s: string) => new Date(s).toISOString();
// Recorded 19:00:00–19:05:00, paused for two minutes, then 19:07:00–19:10:00.
const segments: RecordingSegment[] = [
  {
    wallStart: iso("2026-11-10T19:00:00-05:00"),
    wallEnd: iso("2026-11-10T19:05:00-05:00"),
    mediaStart: 0,
    mediaEnd: 300,
  },
  {
    wallStart: iso("2026-11-10T19:07:00-05:00"),
    wallEnd: iso("2026-11-10T19:10:00-05:00"),
    mediaStart: 300,
    mediaEnd: 480,
  },
];
const photo = (
  captureTime: string | null,
  captureOffset: string | null = "-05:00",
): Photo => ({
  id: "p-1",
  name: "IMG_0001.HEIC",
  original: "o",
  display: "d",
  sha256: "x",
  captureTime,
  captureOffset,
  placement: { at: null, source: "none", reason: "no-time" },
});
const timing = {
  recordingSegments: segments,
  photoTimezone: "-05:00",
  deviceOffset: 0,
};

test("a photo lands at the second it was taken, across a pause", () => {
  assert.deepEqual(placePhoto(timing, photo("2026-11-10T19:02:30")), {
    at: 150,
    source: "clock",
    reason: "",
  });
  // 19:08:00 is one minute into the second stretch: 300s of audio + 60s.
  assert.equal(placePhoto(timing, photo("2026-11-10T19:08:00")).at, 360);
});

test("a photo taken during a pause sits at the pause, and says so", () => {
  assert.deepEqual(placePhoto(timing, photo("2026-11-10T19:06:00")), {
    at: 300,
    source: "clock",
    reason: "gap",
  });
});

test("photos just outside the recording snap to its edge; far ones stay off", () => {
  assert.equal(placePhoto(timing, photo("2026-11-10T18:59:50")).at, 0);
  assert.equal(placePhoto(timing, photo("2026-11-10T19:10:15")).at, 480);
  assert.deepEqual(placePhoto(timing, photo("2026-11-10T18:40:00")), {
    at: null,
    source: "none",
    reason: "before",
  });
  assert.deepEqual(placePhoto(timing, photo("2026-11-10T19:30:00")), {
    at: null,
    source: "none",
    reason: "after",
  });
});

test("the camera's own UTC offset wins; the session's is only a fallback", () => {
  // Same instant written by a phone still set to Pacific time.
  assert.equal(
    placePhoto(timing, photo("2026-11-10T16:02:30", "-08:00")).at,
    150,
  );
  assert.equal(placePhoto(timing, photo("2026-11-10T19:02:30", null)).at, 150);
  assert.equal(captureInstant(photo("2026-11-10T19:02:30", null), ""), null);
});

test("a phone clock that runs fast is corrected without touching the photo", () => {
  const p = photo("2026-11-10T19:05:30");
  assert.equal(placePhoto({ ...timing, deviceOffset: -180 }, p).at, 150);
  assert.equal(p.captureTime, "2026-11-10T19:05:30");
});

test("no capture time and no recording start are reported, never guessed", () => {
  assert.deepEqual(placePhoto(timing, photo(null)), {
    at: null,
    source: "none",
    reason: "no-time",
  });
  assert.deepEqual(
    placePhoto(
      { ...timing, recordingSegments: [] },
      photo("2026-11-10T19:02:30"),
    ),
    { at: null, source: "none", reason: "no-start" },
  );
});

test("placements made by hand or by content survive clock changes", () => {
  const manual = {
    ...photo("2026-11-10T19:02:30"),
    placement: { at: 42, source: "manual", reason: "" } as const,
  };
  assert.equal(placePhoto({ ...timing, deviceOffset: 500 }, manual).at, 42);
  const content = {
    ...photo(null),
    placement: { at: 77, source: "content", reason: "" } as const,
  };
  assert.equal(placePhoto(timing, content).at, 77);
});

test("audio positions map back to wall-clock time", () => {
  assert.equal(wallAt(segments, 360), Date.parse("2026-11-10T19:08:00-05:00"));
  assert.equal(wallAt(segments, 900), null);
  assert.equal(mediaAt([], 0).reason, "no-start");
});

test("stopwatch drift over a long recording is spread out, not treated as failure", () => {
  // An hour measured by the browser as 3603.2s but decoded as 3600s.
  const measured: RecordingSegment[] = [
    {
      wallStart: iso("2026-11-10T19:00:00Z"),
      wallEnd: iso("2026-11-10T20:00:03.200Z"),
      mediaStart: 0,
      mediaEnd: 3603.2,
    },
  ];
  const fitted = fitIntervals(measured, measured[0].wallStart, 3600);
  assert.equal(fitted.exact, true);
  assert.equal(fitted.segments.length, 1);
  assert.equal(fitted.segments[0].mediaEnd, 3600);
  assert.ok(Math.abs(fitted.scale - 3600 / 3603.2) < 1e-9);
});

test("an interrupted recording keeps its pauses and only loses its tail", () => {
  const measured: RecordingSegment[] = [
    {
      wallStart: iso("2026-11-10T19:00:00Z"),
      wallEnd: iso("2026-11-10T19:05:00Z"),
      mediaStart: 0,
      mediaEnd: 300,
    },
    {
      wallStart: iso("2026-11-10T19:07:00Z"),
      wallEnd: iso("2026-11-10T19:10:00Z"),
      mediaStart: 300,
      mediaEnd: 480,
    },
  ];
  // Only 400s made it to disk before the tab died.
  const fitted = fitIntervals(measured, measured[0].wallStart, 400);
  assert.equal(fitted.exact, false);
  assert.equal(fitted.segments.length, 2);
  assert.equal(fitted.segments[1].mediaEnd, 400);
  assert.equal(fitted.segments[1].wallEnd, iso("2026-11-10T19:08:40Z"));
  // With no usable intervals at all, fall back to one continuous stretch.
  const none = fitIntervals([], iso("2026-11-10T19:00:00Z"), 60);
  assert.equal(none.exact, false);
  assert.equal(none.segments[0].mediaEnd, 60);
});

test("intervals that overlap or disagree with the audio are rejected", () => {
  assert.throws(() =>
    validateSegments(
      [
        {
          wallStart: iso("2026-11-10T19:00:00Z"),
          wallEnd: iso("2026-11-10T19:01:00Z"),
          mediaStart: 0,
          mediaEnd: 30,
        },
      ],
      90,
    ),
  );
  assert.throws(() => validateSegments([segments[1], segments[0]], 480));
  assert.doesNotThrow(() => validateSegments(segments, 480));
});

test("clock labels", () => {
  assert.equal(clock(75), "1:15");
  assert.equal(clock(3725), "1:02:05");
  assert.equal(clock(0), "0:00");
});

test("after drift correction a photo lands by how far through the stretch it was taken", () => {
  const start = Date.parse("2026-11-10T19:00:00Z");
  const iso = (seconds: number) =>
    new Date(start + seconds * 1000).toISOString();
  // Two hours on the browser's clock decoded to thirty seconds less.
  const one = fitIntervals(
    [{ wallStart: iso(0), wallEnd: iso(7200), mediaStart: 0, mediaEnd: 7200 }],
    iso(0),
    7170,
  );
  assert.equal(one.exact, true);
  assert.equal(mediaAt(one.segments, start + 3600_000).at, 3585);
  assert.equal(wallAt(one.segments, 3585), start + 3600_000);
  assert.equal(mediaAt(one.segments, start + 7200_000).at, 7170);
  // With a pause: each stretch is scaled on its own, and the pause stays a gap.
  const two = fitIntervals(
    [
      { wallStart: iso(0), wallEnd: iso(1000), mediaStart: 0, mediaEnd: 1000 },
      {
        wallStart: iso(1600),
        wallEnd: iso(2600),
        mediaStart: 1000,
        mediaEnd: 2000,
      },
    ],
    iso(0),
    1995,
  );
  assert.equal(two.exact, true);
  const inSecond = mediaAt(two.segments, start + 2100_000).at!;
  assert.ok(Math.abs(inSecond - 1496.25) < 1e-6);
  assert.ok(Math.abs(wallAt(two.segments, inSecond)! - (start + 2100_000)) < 1);
  assert.deepEqual(mediaAt(two.segments, start + 1300_000), {
    at: 997.5,
    reason: "gap",
  });
});
