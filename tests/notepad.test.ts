import test from "node:test";
import assert from "node:assert/strict";
import { stampLines, typedByTalk, typedNotes } from "../shared/notepad.js";
import type { Talk } from "../shared/types.js";

/** Type `text` into the pad at `now`, the way the notepad does on every change. */
function pad() {
  let lines = [""];
  let stamps: (number | null)[] = [null];
  return {
    set(text: string, now: number) {
      const next = text.split("\n");
      stamps = stampLines(lines, stamps, next, now);
      lines = next;
      return typedNotes(lines, stamps);
    },
  };
}

test("each notepad line keeps the moment it was begun", () => {
  const p = pad();
  p.set("q", 10);
  // Still typing the same line twenty seconds later: it keeps its first time.
  assert.deepEqual(p.set("quantize to 4 bits", 30), [
    { at: 10, text: "quantize to 4 bits" },
  ]);
  // Enter, a blank line, then a new thought.
  p.set("quantize to 4 bits\n\n", 40);
  assert.deepEqual(p.set("quantize to 4 bits\n\nask about evals", 55), [
    { at: 10, text: "quantize to 4 bits" },
    { at: 55, text: "ask about evals" },
  ]);
  // Fixing a typo in the first line later does not move either line.
  assert.deepEqual(p.set("quantise to 4 bits\n\nask about evals", 90), [
    { at: 10, text: "quantise to 4 bits" },
    { at: 55, text: "ask about evals" },
  ]);
  // A line added between two others is stamped now; its neighbours stay.
  assert.deepEqual(
    p.set("quantise to 4 bits\n18 tok/s\n\nask about evals", 120),
    [
      { at: 10, text: "quantise to 4 bits" },
      { at: 120, text: "18 tok/s" },
      { at: 55, text: "ask about evals" },
    ],
  );
  // Deleting a line leaves the others alone; splitting one stamps the new half.
  assert.deepEqual(p.set("quantise to 4 bits\n\nask about evals", 130), [
    { at: 10, text: "quantise to 4 bits" },
    { at: 55, text: "ask about evals" },
  ]);
  assert.deepEqual(p.set("quantise to 4 bits\n\nask about\nevals", 140), [
    { at: 10, text: "quantise to 4 bits" },
    { at: 55, text: "ask about" },
    { at: 140, text: "evals" },
  ]);
  // Clearing the pad and starting over starts the clock over too.
  p.set("", 150);
  assert.deepEqual(p.set("new", 160), [{ at: 160, text: "new" }]);
});

test("typed lines go with the talk they were written during", () => {
  const talk = (id: string, kind: Talk["kind"], start: number, end: number) =>
    ({ id, kind, start, end }) as Talk;
  const talks = [
    talk("welcome", "other", 0, 40),
    talk("a", "talk", 40, 200),
    talk("break", "other", 200, 300),
    talk("b", "talk", 300, 500),
    talk("goodbye", "other", 500, 520),
  ];
  const by = typedByTalk(talks, [
    { at: 510, text: "after the end" },
    { at: 250, text: "in the break" },
    { at: 60, text: "during a" },
    { at: 5, text: "before anything" },
  ]);
  assert.deepEqual(
    by.get("a")!.map((n) => n.text),
    ["before anything", "during a"],
  );
  // Written in a break: kept with the talk that follows; after the last, the last.
  assert.deepEqual(
    by.get("b")!.map((n) => n.text),
    ["in the break", "after the end"],
  );
  assert.equal(
    typedByTalk([talk("x", "other", 0, 10)], [{ at: 1, text: "n" }]).size,
    0,
  );
});
