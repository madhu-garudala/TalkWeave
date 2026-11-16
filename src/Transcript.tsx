import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Flag, Pencil, PenLine, Search, X } from "lucide-react";
import type { Photo, Segment, Session } from "../shared/types";
import { clock } from "../shared/types";
import { mediaUrl } from "./api";
import { Marked } from "./ui";
import { type Player, useActiveIndex, usePlayerState } from "./usePlayer";
import type { Actions } from "./SessionView";

type Row =
  | { kind: "line"; at: number; segment: Segment; newSpeaker: boolean }
  | { kind: "photo"; at: number; photo: Photo }
  | { kind: "flag"; at: number }
  | { kind: "typed"; at: number; text: string };

const Line = memo(function Line({
  segment,
  active,
  newSpeaker,
  query,
  locked,
  play,
  save,
}: {
  segment: Segment;
  active: boolean;
  newSpeaker: boolean;
  query: string;
  locked: boolean;
  play: (at: number) => void;
  save: (id: string, text: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(segment.text);
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (active)
      ref.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active]);
  return (
    <li
      ref={ref}
      className={
        "line" + (active ? " active" : "") + (newSpeaker ? " new-speaker" : "")
      }
      id={"line-" + segment.id}
    >
      <button
        className="stamp"
        onClick={() => play(segment.start)}
        aria-label={`Play from ${clock(segment.start)}`}
      >
        {clock(segment.start)}
      </button>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim() && text.trim() !== segment.text)
              save(segment.id, text);
            setEditing(false);
          }}
        >
          <textarea
            aria-label="Correct this line"
            autoFocus
            rows={3}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey)
                e.currentTarget.form?.requestSubmit();
              if (e.key === "Escape") setEditing(false);
            }}
          />
          <div className="button-row">
            <button className="button small">Save</button>
            <button
              type="button"
              className="link"
              onClick={() => setEditing(false)}
            >
              Cancel
            </button>
            {segment.edited && (
              <button
                type="button"
                className="link"
                onClick={() => setText(segment.rawText)}
              >
                Use original
              </button>
            )}
          </div>
        </form>
      ) : (
        <p onClick={() => play(segment.start)}>
          <Marked text={segment.text} query={query} />
          {segment.edited && <span className="edited-tag"> corrected</span>}
        </p>
      )}
      {!editing && (
        <button
          className="icon edit"
          disabled={locked}
          aria-label="Correct this line"
          onClick={() => {
            setText(segment.text);
            setEditing(true);
          }}
        >
          <Pencil size={13} />
        </button>
      )}
    </li>
  );
});

/** The raw weave: every sentence in order, with photos where they were taken. */
export function Transcript({
  s,
  player,
  actions,
  onPhoto,
  close,
}: {
  s: Session;
  player: Player;
  actions: Actions;
  onPhoto: (id: string) => void;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const rows = useMemo(() => {
    const out: Row[] = [];
    let previous = "";
    for (const segment of s.transcript) {
      // Speaker tags only mean something within one transcription window.
      const changed =
        !!previous &&
        !!segment.speaker &&
        previous !== segment.speaker &&
        previous.slice(0, -1) === segment.speaker.slice(0, -1);
      out.push({
        kind: "line",
        at: segment.start,
        segment,
        newSpeaker: changed,
      });
      if (segment.speaker) previous = segment.speaker;
    }
    for (const photo of s.photos)
      if (photo.placement.at !== null)
        out.push({ kind: "photo", at: photo.placement.at, photo });
    for (const mark of s.marks) out.push({ kind: "flag", at: mark });
    for (const note of s.typed)
      out.push({ kind: "typed", at: note.at, text: note.text });
    const rank = { photo: 0, flag: 1, typed: 2, line: 3 };
    return out.sort((a, b) => a.at - b.at || rank[a.kind] - rank[b.kind]);
  }, [s.transcript, s.photos, s.marks, s.typed]);
  const starts = useMemo(
    () => s.transcript.map((t) => t.start),
    [s.transcript],
  );
  const activeIndex = useActiveIndex(player, starts);
  const { playing } = usePlayerState(player);
  const activeId =
    playing || player.time() > 0 ? s.transcript[activeIndex]?.id : undefined;
  const save = useMemo(
    () => (id: string, text: string) =>
      void actions.update(
        "Saving correction",
        `/sessions/${s.id}/transcript/${id}`,
        "PATCH",
        { text },
      ),
    [actions, s.id],
  );
  const shown = q
    ? rows.filter(
        (row) =>
          row.kind === "line" && row.segment.text.toLowerCase().includes(q),
      )
    : rows;
  return (
    <aside className="transcript" aria-label="Transcript">
      <div className="transcript-head">
        <h2>Transcript</h2>
        <label className="search">
          <Search size={14} />
          <input
            aria-label="Search the transcript"
            placeholder="Search what was said"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <button className="icon" onClick={close} aria-label="Close transcript">
          <X size={18} />
        </button>
      </div>
      {!s.transcript.length ? (
        <p className="soft pad">
          {s.windows.length && s.windows.every((w) => w.done)
            ? "No speech was picked up in this recording."
            : "What was said appears here once you weave."}
        </p>
      ) : !shown.length ? (
        <p className="soft pad">Nothing said matches “{query}”.</p>
      ) : (
        <ol>
          {shown.map((row) =>
            row.kind === "line" ? (
              <Line
                key={row.segment.id}
                segment={row.segment}
                active={row.segment.id === activeId}
                newSpeaker={row.newSpeaker && !q}
                query={query}
                locked={actions.locked}
                play={player.playFrom}
                save={save}
              />
            ) : row.kind === "photo" ? (
              <li key={row.photo.id} className="line photo-line">
                <span className="stamp static">{clock(row.at)}</span>
                <button
                  onClick={() => onPhoto(row.photo.id)}
                  aria-label={`Open photo taken at ${clock(row.at)}`}
                >
                  <img
                    src={mediaUrl(s, row.photo.display)}
                    alt={row.photo.analysis?.title || row.photo.name}
                    loading="lazy"
                  />
                  <span>{row.photo.analysis?.title || "Photo taken here"}</span>
                </button>
              </li>
            ) : row.kind === "typed" ? (
              <li key={"typed-" + row.at + row.text} className="line flag-line">
                <span className="stamp static">{clock(row.at)}</span>
                <span>
                  <PenLine size={12} /> You wrote: {row.text}
                </span>
              </li>
            ) : (
              <li key={"flag-" + row.at} className="line flag-line">
                <span className="stamp static">{clock(row.at)}</span>
                <span>
                  <Flag size={12} /> You flagged this moment
                </span>
              </li>
            ),
          )}
        </ol>
      )}
    </aside>
  );
}
