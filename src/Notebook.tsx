import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  Pencil,
  Play,
  Quote,
  Search,
  X,
} from "lucide-react";
import type {
  AskNote,
  Block,
  Photo,
  Session,
  Talk,
  TypedNote,
} from "../shared/types";
import { clock } from "../shared/types";
import { byTimeline } from "../shared/timeline";
import { byTalk, typedByTalk } from "../shared/notepad";
import { mediaUrl } from "./api";
import {
  AskLines,
  Marked,
  TypedLines,
  lengthLabel,
  placementLabel,
} from "./ui";
import { type Player, useActiveIndex, usePlayerState } from "./usePlayer";
import type { Actions } from "./SessionView";

const NONE: TypedNote[] = [];
const NO_ASKS: AskNote[] = [];
const lines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/^\s*[-•*]\s*/, "").trim())
    .filter(Boolean);

function talkText(
  talk: Talk,
  photos: Map<string, Photo>,
  typed: TypedNote[] = [],
) {
  return [
    talk.title,
    talk.speaker,
    talk.summary,
    talk.myNote,
    ...typed.map((note) => note.text),
    ...talk.takeaways,
    ...talk.mentions.flatMap((m) => [m.name, m.detail]),
    ...talk.blocks.flatMap((b) => [
      b.heading,
      b.slideNote,
      b.quote,
      ...b.points,
      ...b.photoIds.flatMap((id) => [
        photos.get(id)?.analysis?.title || "",
        photos.get(id)?.analysis?.text || "",
      ]),
    ]),
  ]
    .join("\n")
    .toLowerCase();
}

function Figure({
  s,
  photo,
  onPhoto,
}: {
  s: Session;
  photo: Photo;
  onPhoto: (id: string) => void;
}) {
  const at = photo.placement.at;
  return (
    <figure className="slide">
      <button
        onClick={() => onPhoto(photo.id)}
        aria-label={`Open photo: ${photo.analysis?.title || photo.name}`}
      >
        <img
          src={mediaUrl(s, photo.display)}
          alt={
            photo.analysis?.description ||
            photo.analysis?.title ||
            "Photo from the talk"
          }
          loading="lazy"
        />
      </button>
      <figcaption>
        {photo.analysis?.title && <span>{photo.analysis.title}</span>}
        <small>
          {at === null
            ? placementLabel(photo)
            : photo.placement.source === "content"
              ? `matched to ${clock(at)}`
              : `taken at ${clock(at)}`}
        </small>
      </figcaption>
    </figure>
  );
}

const BlockView = memo(function BlockView({
  s,
  block,
  photos,
  query,
  playing,
  play,
  onPhoto,
}: {
  s: Session;
  block: Block;
  photos: Map<string, Photo>;
  query: string;
  playing: boolean;
  play: (at: number) => void;
  onPhoto: (id: string) => void;
}) {
  const shots = block.photoIds
    .map((id) => photos.get(id))
    .filter((p): p is Photo => !!p);
  return (
    <section className={"block" + (playing ? " playing" : "")} id={block.id}>
      <button
        className="stamp"
        onClick={() => play(block.start)}
        aria-label={`Play from ${clock(block.start)}`}
        title="Listen to this part"
      >
        <Play size={10} />
        {clock(block.start)}
      </button>
      <div className="block-body">
        {block.heading && (
          <h4>
            <Marked text={block.heading} query={query} />
          </h4>
        )}
        {block.points.length > 0 && (
          <ul>
            {block.points.map((point, i) => (
              <li key={i}>
                <Marked text={point} query={query} />
              </li>
            ))}
          </ul>
        )}
        {block.quote && (
          <blockquote>
            <Quote size={14} />
            <Marked text={block.quote} query={query} />
          </blockquote>
        )}
        {shots.length > 0 && (
          <div className={"slides" + (shots.length > 1 ? " many" : "")}>
            {shots.map((photo) => (
              <Figure key={photo.id} s={s} photo={photo} onPhoto={onPhoto} />
            ))}
          </div>
        )}
        {block.slideNote && (
          <p className="slide-note">
            <strong>On the slide</strong>{" "}
            <Marked text={block.slideNote} query={query} />
          </p>
        )}
      </div>
    </section>
  );
});

function MyNote({
  s,
  talk,
  typed,
  asks,
  query,
  player,
  actions,
}: {
  s: Session;
  talk: Talk;
  /** What the attendee typed in the notepad during this talk. */
  typed: TypedNote[];
  /** What they asked for help with during it. */
  asks: AskNote[];
  query: string;
  player: Player;
  actions: Actions;
}) {
  const [text, setText] = useState(talk.myNote);
  const [saved, setSaved] = useState(false);
  const dirty = useRef(false);
  useEffect(() => {
    if (!dirty.current) setText(talk.myNote);
  }, [talk.myNote]);
  async function commit() {
    if (!dirty.current || text === talk.myNote) return;
    if (
      await actions.update(
        "Saving",
        `/sessions/${s.id}/talks/${talk.id}`,
        "PATCH",
        { myNote: text },
        true,
      )
    ) {
      dirty.current = false;
      setSaved(true);
    }
  }
  return (
    <div className="my-note">
      <label htmlFor={"note-" + talk.id}>
        My notes
        {saved && !dirty.current && (
          <small role="status">
            <Check size={12} /> Saved
          </small>
        )}
      </label>
      <TypedLines notes={typed} play={player.playFrom} query={query} />
      <AskLines asks={asks} play={player.playFrom} />
      <textarea
        id={"note-" + talk.id}
        rows={Math.max(2, text.split("\n").length)}
        placeholder={
          typed.length
            ? "Add to what you typed during the talk. Yours alone: weaving never changes it."
            : "Anything you want to remember or follow up on. Yours alone: weaving never changes it."
        }
        value={text}
        onChange={(e) => {
          dirty.current = true;
          setSaved(false);
          setText(e.target.value);
        }}
        onBlur={() => void commit()}
      />
    </div>
  );
}

function TalkEditor({
  s,
  talk,
  actions,
  close,
}: {
  s: Session;
  talk: Talk;
  actions: Actions;
  close: () => void;
}) {
  const [title, setTitle] = useState(talk.title);
  const [speaker, setSpeaker] = useState(talk.speaker);
  const [summary, setSummary] = useState(talk.summary);
  const [takeaways, setTakeaways] = useState(talk.takeaways.join("\n"));
  const [blocks, setBlocks] = useState(() =>
    talk.blocks.map((b) => ({
      id: b.id,
      heading: b.heading,
      points: b.points.join("\n"),
      slideNote: b.slideNote,
    })),
  );
  const edit = (id: string, change: Partial<(typeof blocks)[number]>) =>
    setBlocks((all) => all.map((b) => (b.id === id ? { ...b, ...change } : b)));
  return (
    <form
      className="talk-editor"
      aria-label={`Edit ${talk.title}`}
      onSubmit={(e) => {
        e.preventDefault();
        void actions
          .update("Saving", `/sessions/${s.id}/talks/${talk.id}`, "PATCH", {
            title: title.trim() || talk.title,
            speaker,
            summary,
            takeaways: lines(takeaways),
            blocks: blocks.map((b) => ({ ...b, points: lines(b.points) })),
          })
          .then((ok) => ok && close());
      }}
    >
      <div className="field-pair">
        <label>
          Talk title
          <input
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            maxLength={300}
          />
        </label>
        <label>
          Speaker
          <input
            value={speaker}
            onChange={(e) => setSpeaker(e.target.value)}
            maxLength={200}
          />
        </label>
      </div>
      <label>
        In short
        <textarea
          rows={3}
          value={summary}
          onChange={(e) => setSummary(e.target.value)}
        />
      </label>
      {blocks.map((block, i) => (
        <fieldset key={block.id}>
          <legend>{clock(talk.blocks[i].start)}</legend>
          <label>
            Heading
            <input
              value={block.heading}
              onChange={(e) => edit(block.id, { heading: e.target.value })}
              maxLength={300}
            />
          </label>
          <label>
            Points, one per line
            <textarea
              rows={Math.max(3, block.points.split("\n").length)}
              value={block.points}
              onChange={(e) => edit(block.id, { points: e.target.value })}
            />
          </label>
          {(block.slideNote || talk.blocks[i].photoIds.length > 0) && (
            <label>
              On the slide
              <textarea
                rows={2}
                value={block.slideNote}
                onChange={(e) => edit(block.id, { slideNote: e.target.value })}
              />
            </label>
          )}
        </fieldset>
      ))}
      <label>
        Takeaways, one per line
        <textarea
          rows={Math.max(3, takeaways.split("\n").length)}
          value={takeaways}
          onChange={(e) => setTakeaways(e.target.value)}
        />
      </label>
      <div className="button-row">
        <button className="primary" disabled={actions.locked}>
          Save changes
        </button>
        <button type="button" className="button" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function TalkView({
  s,
  talk,
  number,
  photos,
  typed,
  asks,
  query,
  activeBlock,
  player,
  actions,
  onPhoto,
}: {
  s: Session;
  talk: Talk;
  number: number;
  photos: Map<string, Photo>;
  typed: TypedNote[];
  asks: AskNote[];
  query: string;
  activeBlock: string;
  player: Player;
  actions: Actions;
  onPhoto: (id: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <article className="talk" id={talk.id} aria-labelledby={talk.id + "-title"}>
      <header className="talk-head">
        <p className="eyebrow">
          <span>Talk {number}</span>
          <button
            className="stamp"
            onClick={() => player.playFrom(talk.start)}
            aria-label={`Play talk ${number} from ${clock(talk.start)}`}
          >
            <Play size={10} />
            {clock(talk.start)} – {clock(talk.end)}
          </button>
          <span className="soft">{lengthLabel(talk.end - talk.start)}</span>
          {talk.edited && <span className="soft">edited by you</span>}
        </p>
        <h3 id={talk.id + "-title"}>
          <Marked text={talk.title} query={query} />
        </h3>
        {talk.speaker && (
          <p className="speaker">
            <Marked text={talk.speaker} query={query} />
          </p>
        )}
        {!editing && (
          <button
            className="icon edit"
            disabled={actions.locked}
            onClick={() => setEditing(true)}
            aria-label={`Edit ${talk.title}`}
            title="Edit these notes"
          >
            <Pencil size={15} />
          </button>
        )}
      </header>
      {editing ? (
        <TalkEditor
          s={s}
          talk={talk}
          actions={actions}
          close={() => setEditing(false)}
        />
      ) : (
        <>
          {talk.summary && (
            <p className="summary">
              <Marked text={talk.summary} query={query} />
            </p>
          )}
          <div className="thread">
            {talk.blocks.map((block) => (
              <BlockView
                key={block.id}
                s={s}
                block={block}
                photos={photos}
                query={query}
                playing={block.id === activeBlock}
                play={player.playFrom}
                onPhoto={onPhoto}
              />
            ))}
          </div>
          {talk.takeaways.length > 0 && (
            <section className="takeaways" aria-label="Takeaways">
              <h4>Take away</h4>
              <ul>
                {talk.takeaways.map((item, i) => (
                  <li key={i}>
                    <Check size={15} />
                    <span>
                      <Marked text={item} query={query} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {talk.mentions.length > 0 && (
            <section className="mentions" aria-label="Mentioned">
              <h4>Mentioned</h4>
              <dl>
                {talk.mentions.map((mention, i) => (
                  <div key={i}>
                    <dt>
                      <Marked text={mention.name} query={query} />
                    </dt>
                    <dd>
                      <Marked text={mention.detail} query={query} />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          )}
        </>
      )}
      <MyNote
        s={s}
        talk={talk}
        typed={typed}
        asks={asks}
        query={query}
        player={player}
        actions={actions}
      />
    </article>
  );
}

/** The woven notes: one section per talk, read top to bottom. */
export function Notebook({
  s,
  player,
  actions,
  onPhoto,
  openSources,
  openTranscript,
}: {
  s: Session;
  player: Player;
  actions: Actions;
  onPhoto: (id: string) => void;
  openSources: () => void;
  openTranscript: () => void;
}) {
  const notes = s.notes!;
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const photos = useMemo(
    () => new Map(s.photos.map((p) => [p.id, p])),
    [s.photos],
  );
  const talks = notes.talks;
  const real = talks.filter((t) => t.kind === "talk");
  const typed = useMemo(() => typedByTalk(talks, s.typed), [talks, s.typed]);
  const asks = useMemo(() => byTalk(talks, s.asks), [talks, s.asks]);
  const shown = useMemo(
    () =>
      q
        ? talks.filter(
            (t) =>
              t.kind === "talk" &&
              talkText(t, photos, typed.get(t.id)).includes(q),
          )
        : talks,
    [talks, photos, typed, q],
  );
  const loose = useMemo(() => {
    const used = new Set(
      talks.flatMap((t) => t.blocks.flatMap((b) => b.photoIds)),
    );
    return byTimeline(s.photos.filter((p) => !used.has(p.id)));
  }, [talks, s.photos]);
  const blocks = useMemo(() => talks.flatMap((t) => t.blocks), [talks]);
  const starts = useMemo(() => blocks.map((b) => b.start), [blocks]);
  const index = useActiveIndex(player, starts);
  const { playing } = usePlayerState(player);
  const activeBlock = playing ? blocks[index]?.id || "" : "";
  const stale = notes.evidenceRevision !== s.evidenceRevision;
  const sample = s.mode === "fixture";
  const spoken = s.transcript.some((t) => t.text.toLowerCase().includes(q));
  return (
    <div className="notebook">
      <nav className="talk-nav" aria-label="Talks">
        <label className="search">
          <Search size={15} />
          <input
            aria-label="Search these notes"
            placeholder="Search these notes"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              className="icon"
              onClick={() => setQuery("")}
              aria-label="Clear search"
            >
              <X size={14} />
            </button>
          )}
        </label>
        <ol>
          {real.map((talk, i) => (
            <li key={talk.id} className={shown.includes(talk) ? "" : "dim"}>
              <a href={"#" + talk.id} onClick={(e) => jump(e, talk.id)}>
                <span className="n">{i + 1}</span>
                <span>
                  <strong>{talk.title}</strong>
                  <small>
                    {[talk.speaker, clock(talk.start)]
                      .filter(Boolean)
                      .join(" · ")}
                  </small>
                </span>
              </a>
            </li>
          ))}
        </ol>
        {loose.length > 0 && !q && (
          <a
            className="more"
            href="#more-photos"
            onClick={(e) => jump(e, "more-photos")}
          >
            Other photos ({loose.length})
          </a>
        )}
      </nav>
      <div className="talks">
        {sample && (
          <p className="notice">
            <AlertCircle size={16} />
            <span>
              A sample to show how a woven notebook reads. These notes were
              written by hand and the recording is silence; real notebooks play
              back what was said.
            </span>
          </p>
        )}
        {stale && !sample && (
          <p className="notice warn">
            <AlertCircle size={16} />
            <span>
              The recording, photos or transcript changed after these notes were
              written.{" "}
              <button className="link" onClick={openSources}>
                Weave again
              </button>{" "}
              to bring them up to date.
            </span>
          </p>
        )}
        {q && !shown.length && (
          <div className="empty">
            <p>Nothing in the notes matches “{query}”.</p>
            {spoken && (
              <button className="button" onClick={openTranscript}>
                It was said, though: open the transcript
              </button>
            )}
          </div>
        )}
        {shown.map((talk) =>
          talk.kind === "other" ? (
            <div className="interlude" key={talk.id} id={talk.id}>
              <button
                className="stamp"
                onClick={() => player.playFrom(talk.start)}
                aria-label={`Play from ${clock(talk.start)}`}
              >
                <Play size={10} />
                {clock(talk.start)}
              </button>
              <span>
                {talk.title || "Between talks"} ·{" "}
                {lengthLabel(talk.end - talk.start)}
              </span>
            </div>
          ) : (
            <TalkView
              key={talk.id}
              s={s}
              talk={talk}
              number={real.indexOf(talk) + 1}
              photos={photos}
              typed={typed.get(talk.id) || NONE}
              asks={asks.get(talk.id) || NO_ASKS}
              query={query}
              activeBlock={activeBlock}
              player={player}
              actions={actions}
              onPhoto={onPhoto}
            />
          ),
        )}
        {loose.length > 0 && !q && (
          <section
            className="talk loose"
            id="more-photos"
            aria-labelledby="more-photos-title"
          >
            <h3 id="more-photos-title">Other photos</h3>
            <p className="soft">
              Taken outside the recording, between talks, or without a time that
              could be matched. Open one to put it where it belongs, then weave
              again.
            </p>
            <div className="slides many">
              {loose.map((photo) => (
                <Figure key={photo.id} s={s} photo={photo} onPhoto={onPhoto} />
              ))}
            </div>
          </section>
        )}
        {!q && (
          <footer className="notes-foot soft small">
            <p>
              Written by AI ({notes.model}) from the recording and your photos
              on{" "}
              {new Date(notes.generatedAt).toLocaleString(undefined, {
                dateStyle: "medium",
                timeStyle: "short",
              })}
              . Check anything important against{" "}
              <button className="link" onClick={openTranscript}>
                what was actually said
              </button>
              .
            </p>
            {s.previousNotes && !sample && (
              <p>
                <button
                  className="link"
                  disabled={actions.locked}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Swap these notes for the version from before the last weave? You can swap back the same way.",
                      )
                    )
                      void actions.update(
                        "Restoring",
                        `/sessions/${s.id}/restore-notes`,
                        "POST",
                      );
                  }}
                >
                  Bring back the version from before the last weave
                </button>
              </p>
            )}
          </footer>
        )}
      </div>
    </div>
  );
}

function jump(e: React.MouseEvent, id: string) {
  // The address bar's hash is the notebook's route, so scroll by hand.
  e.preventDefault();
  document
    .getElementById(id)
    ?.scrollIntoView({ behavior: "smooth", block: "start" });
}
