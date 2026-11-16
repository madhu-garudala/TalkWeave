import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link2, LoaderCircle, Play, X } from "lucide-react";
import type { AskNote, Photo, Session, TypedNote } from "../shared/types";
import { clock } from "../shared/types";
import { captureInstant, wallAt } from "../shared/timeline";

export function Modal({
  title,
  children,
  close,
  className = "",
}: {
  title: string;
  children: ReactNode;
  close: () => void;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog}
      className={className}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      onClick={(e) => {
        // A click on the backdrop lands on the dialog element itself.
        if (e.target === dialog.current) close();
      }}
    >
      <div className="modal-body">
        <div className="modal-head">
          <h2>{title}</h2>
          <button className="icon" aria-label="Close" onClick={close}>
            <X size={19} />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export const timeOfDay = (ms: number, seconds = false) =>
  new Date(ms).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
    ...(seconds ? { second: "2-digit" } : {}),
  });

export const dayLabel = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });

export function lengthLabel(seconds: number) {
  if (seconds < 90) return `${Math.round(seconds)} sec`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60
    ? `${minutes} min`
    : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const span = (ms: number) => {
  const minutes = Math.round(Math.abs(ms) / 60000);
  if (minutes < 1) return "seconds";
  if (minutes < 90) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `${hours} hours` : `${Math.round(hours / 24)} days`;
};

/** Short badge for a photo: where it sits, or why it doesn't. */
export function placementLabel(photo: Photo) {
  const { at, source, reason } = photo.placement;
  if (at !== null) return clock(at);
  if (reason === "before") return "Before";
  if (reason === "after") return "After";
  return source === "none" && reason === "no-start" ? "Unplaced" : "No time";
}

/** One sentence explaining a photo's place on the timeline. */
export function placementStory(s: Session, photo: Photo) {
  const { at, source, reason } = photo.placement;
  const instant = captureInstant(photo, s.photoTimezone);
  const taken = instant === null ? "" : timeOfDay(instant, true);
  if (at !== null) {
    if (source === "manual") return `You placed this at ${clock(at)}.`;
    if (source === "frame")
      return `A frame from the video: this slide came on screen at about ${clock(at)}.`;
    if (source === "content")
      return `This file has no usable timestamp, so it was matched to ${clock(at)} by what it shows.`;
    if (reason === "gap")
      return `Taken at ${taken}, while listening was paused. It sits at ${clock(at)}, where the pause falls.`;
    return `Taken at ${taken}, ${clock(at)} into the recording.`;
  }
  if (reason === "no-time")
    return photo.captureTime
      ? "This photo's timestamp has no time zone, so it can't be placed yet."
      : "This file carries no capture time (screenshots and photos sent through chat apps lose it). It will be matched by what it shows when you weave.";
  if (reason === "no-start")
    return `Taken at ${taken}. The recording's start time isn't known yet, so it can't be placed by the clock.`;
  const first = s.recordingSegments[0];
  const last = s.recordingSegments.at(-1);
  const shifted = instant! + s.deviceOffset * 1000;
  return reason === "before" && first
    ? `Taken at ${taken}, ${span(Date.parse(first.wallStart) - shifted)} before the recording started.`
    : last
      ? `Taken at ${taken}, ${span(shifted - Date.parse(last.wallEnd))} after the recording ended.`
      : `Taken at ${taken}.`;
}

/** Wall-clock label for a moment in the audio, when it is known. */
export function wallLabel(s: Session, at: number) {
  const ms = wallAt(s.recordingSegments, at);
  return ms === null ? "" : timeOfDay(ms);
}

/** Split text around case-insensitive matches of a query for highlighting. */
export function Marked({ text, query }: { text: string; query: string }) {
  const q = query.trim();
  if (!q) return <>{text}</>;
  const lower = text.toLowerCase();
  const needle = q.toLowerCase();
  const parts: ReactNode[] = [];
  let from = 0;
  for (
    let at = lower.indexOf(needle);
    at !== -1;
    at = lower.indexOf(needle, from)
  ) {
    if (at > from) parts.push(text.slice(from, at));
    parts.push(<mark key={at}>{text.slice(at, at + needle.length)}</mark>);
    from = at + needle.length;
  }
  parts.push(text.slice(from));
  return <>{parts}</>;
}

/** Lines typed in the notepad while listening, each leading back to its moment. */
export function TypedLines({
  notes,
  play,
  query = "",
}: {
  notes: TypedNote[];
  play: (at: number) => void;
  query?: string;
}) {
  if (!notes.length) return null;
  return (
    <ul className="typed-lines" aria-label="Typed while listening">
      {notes.map((note, i) => (
        <li key={i}>
          <button
            className="stamp"
            onClick={() => play(note.at)}
            aria-label={`Play from ${clock(note.at)}`}
            title="Hear what was being said when you wrote this"
          >
            <Play size={10} />
            {clock(note.at)}
          </button>
          <span>
            <Marked text={note.text} query={query} />
          </span>
        </li>
      ))}
    </ul>
  );
}

const MIC = "talkweave-mic-processing";
/** Whether to record with the browser's echo cancellation and noise suppression. */
export function micProcessing() {
  try {
    return localStorage.getItem(MIC) === "on";
  } catch {
    return false;
  }
}

/**
 * Off by default: voice clean-up is tuned for a voice close to the
 * microphone. The switch exists so the two can be compared in a real room.
 */
export function MicOption() {
  const [on, setOn] = useState(micProcessing);
  return (
    <label className="option soft small">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => {
          setOn(e.target.checked);
          try {
            localStorage.setItem(MIC, e.target.checked ? "on" : "off");
          } catch {
            /* It then applies to nothing, which is the default anyway. */
          }
        }}
      />
      Use the browser's voice clean-up (echo cancellation and noise suppression)
      for the next recording
    </label>
  );
}

/** What was asked while listening, and what came back. */
export function AskLines({
  asks,
  play,
}: {
  asks: AskNote[];
  play: (at: number) => void;
}) {
  if (!asks.length) return null;
  return (
    <ul className="typed-lines ask-lines" aria-label="Asked while listening">
      {asks.map((turn, i) => (
        <li key={i}>
          <button
            className="stamp"
            onClick={() => play(turn.at)}
            aria-label={`Play from ${clock(turn.at)}`}
            title="Hear what was being said when you asked"
          >
            <Play size={10} />
            {clock(turn.at)}
          </button>
          <span>
            <strong>
              {turn.kind === "suggest"
                ? "Questions suggested for the speaker"
                : turn.question}
            </strong>
            {turn.answer.split("\n").map((line, n) => (
              <span key={n} className="ask-answer">
                {line}
              </span>
            ))}
            <small>
              Answered mid-talk from a rough transcript; it may be wrong.
            </small>
          </span>
        </li>
      ))}
    </ul>
  );
}

export type LinkOptions = { slides: boolean; captions: boolean };

/** Paste the address of a page that plays a video or a recording, or of an article. */
export function LinkForm({
  submit,
  busy,
  disabled,
  available,
  label,
  initial = "",
  autoFocus = false,
}: {
  submit: (url: string, options: LinkOptions) => void;
  busy: boolean;
  disabled: boolean;
  /** yt-dlp is installed. */
  available: boolean;
  label: string;
  initial?: string;
  autoFocus?: boolean;
}) {
  const [url, setUrl] = useState(initial);
  const [slides, setSlides] = useState(true);
  const [captions, setCaptions] = useState(false);
  return (
    <form
      className="link-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (url.trim()) submit(url.trim(), { slides, captions });
      }}
    >
      <div className="link-row">
        <Link2 size={17} />
        <input
          type="text"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          aria-label="Link to a video, a recording or an article"
          placeholder="https://www.youtube.com/watch?v=…"
          value={url}
          disabled={busy || disabled}
          onChange={(e) => setUrl(e.target.value)}
        />
        <button
          className="primary"
          disabled={busy || disabled || !available || !url.trim()}
        >
          {busy && <LoaderCircle className="spin" size={16} />}
          {busy ? "Looking at the page…" : label}
        </button>
      </div>
      <div className="link-options soft small">
        <label className="option">
          <input
            type="checkbox"
            checked={slides}
            disabled={busy || disabled}
            onChange={(e) => setSlides(e.target.checked)}
          />
          Pull the slides from the video
        </label>
        <label
          className="option"
          title="Faster and free, but captions have no speakers and vary in quality"
        >
          <input
            type="checkbox"
            checked={captions}
            disabled={busy || disabled}
            onChange={(e) => setCaptions(e.target.checked)}
          />
          Use its captions instead of transcribing
        </label>
      </div>
      {!available && (
        <p className="notice warn">
          Bringing in a link needs yt-dlp. Install it (for example{" "}
          <code>brew install yt-dlp</code>) and restart TalkWeave.
        </p>
      )}
    </form>
  );
}
