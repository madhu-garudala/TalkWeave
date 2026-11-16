import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Check,
  ChevronDown,
  CircleDashed,
  FileAudio,
  ImagePlus,
  LoaderCircle,
  Mic,
  Sparkles,
} from "lucide-react";
import type { CaptureMetadata, Config, Session } from "../shared/types";
import { LIMITS } from "../shared/types";
import { byTimeline, captureInstant } from "../shared/timeline";
import { api, mediaUrl } from "./api";
import { Recorder } from "./Recorder";
import { Timeline } from "./Timeline";
import {
  AskLines,
  LinkForm,
  type LinkOptions,
  TypedLines,
  dayLabel,
  lengthLabel,
  placementLabel,
  timeOfDay,
} from "./ui";
import type { Player } from "./usePlayer";
import type { Actions } from "./SessionView";

const IMAGE = /\.(jpe?g|png|heic|heif)$/i;

/** `datetime-local` value (to the second) for an instant, in this browser's zone. */
function localInput(ms: number) {
  const d = new Date(ms - new Date(ms).getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 19);
}

const FETCH = ["fetch", "Fetching the recording from the link"] as const;
const SLIDES = ["slides", "Pulling the slides from the video"] as const;
const STAGES = [
  ["transcribe", "Writing down what was said"],
  ["photos", "Reading your photos"],
  ["outline", "Finding where each talk starts and ends"],
  ["notes", "Writing the notes"],
] as const;

function WeaveProgress({ s, cancel }: { s: Session; cancel: () => void }) {
  const stages = s.link
    ? [
        FETCH,
        // Only shown when it was asked for, or already happened.
        ...(s.job.stage === "slides" ||
        s.photos.some((p) => p.placement.source === "frame")
          ? [SLIDES]
          : []),
        // Captions stand in for the transcription step.
        ...STAGES.filter(
          ([stage]) => stage !== "transcribe" || !s.link?.captions,
        ),
      ]
    : STAGES;
  const current = stages.findIndex(([stage]) => stage === s.job.stage);
  const fetching = s.job.stage === "fetch" || s.job.stage === "slides";
  return (
    <section
      className="card weaving"
      aria-label="Weaving progress"
      role="status"
    >
      <h2>
        <LoaderCircle className="spin" size={20} />
        {fetching ? "Bringing in the recording" : "Weaving your notes"}
      </h2>
      <ol className="stages">
        {stages.map(([stage, label], i) => (
          <li
            key={stage}
            className={i < current ? "done" : i === current ? "now" : ""}
          >
            {i < current ? (
              <Check size={15} />
            ) : i === current ? (
              <LoaderCircle className="spin" size={15} />
            ) : (
              <CircleDashed size={15} />
            )}
            <span>{label}</span>
            {i === current && fetching && s.job.done > 0 && (
              <small>{s.job.done}%</small>
            )}
            {i === current && !fetching && s.job.total > 1 && (
              <small>
                {s.job.done} of {s.job.total}
              </small>
            )}
          </li>
        ))}
      </ol>
      <p className="soft small">
        You can leave this page; it keeps going.
        {fetching
          ? s.link && ` “${s.link.title}”`
          : " Finished parts are kept if you stop."}
      </p>
      <button className="link" onClick={cancel}>
        Stop
      </button>
    </section>
  );
}

function Alignment({ s, actions }: { s: Session; actions: Actions }) {
  const patch = (body: unknown) =>
    actions.update("Lining up photos", `/sessions/${s.id}`, "PATCH", body);
  const [start, setStart] = useState(
    s.recordingStart ? localInput(Date.parse(s.recordingStart)) : "",
  );
  useEffect(
    () =>
      setStart(
        s.recordingStart ? localInput(Date.parse(s.recordingStart)) : "",
      ),
    [s.recordingStart],
  );
  const needsZone = s.photos.some((p) => p.captureTime && !p.captureOffset);
  const zones = useMemo(() => {
    const out: string[] = [];
    for (let m = -12 * 60; m <= 14 * 60; m += 30) {
      const abs = Math.abs(m);
      out.push(
        `${m < 0 ? "-" : "+"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`,
      );
    }
    if (!out.includes(s.photoTimezone)) out.push(s.photoTimezone);
    return out;
  }, [s.photoTimezone]);
  const shift = s.deviceOffset;
  return (
    <div className="alignment">
      <div className="field">
        <span className="label">Move every photo earlier or later</span>
        <div className="button-row">
          {[-10, -1, 1, 10].map((step) => (
            <button
              key={step}
              className="button small"
              disabled={actions.locked}
              onClick={() =>
                void patch({
                  deviceOffset: Math.round((shift + step) * 10) / 10,
                })
              }
              aria-label={`Move photos ${Math.abs(step)} seconds ${step < 0 ? "earlier" : "later"}`}
            >
              {step < 0 ? "−" : "+"}
              {Math.abs(step)} s
            </button>
          ))}
          <span className="soft small">
            {shift === 0
              ? "Using the camera's clock as is"
              : `Shifted ${Math.abs(shift)} s ${shift < 0 ? "earlier" : "later"}`}
          </span>
          {shift !== 0 && (
            <button
              className="link"
              disabled={actions.locked}
              onClick={() => void patch({ deviceOffset: 0 })}
            >
              Reset
            </button>
          )}
        </div>
        <p className="soft small">
          Easier: open a photo, play the recording to the moment that slide is
          discussed, and choose “Shift all photos to match”.
        </p>
      </div>
      {s.startSource !== "capture" && (
        <form
          className="field"
          onSubmit={(e) => {
            e.preventDefault();
            if (start)
              void patch({ recordingStart: new Date(start).toISOString() });
          }}
        >
          <label className="label" htmlFor="recording-start">
            When this recording started
          </label>
          <div className="button-row">
            <input
              id="recording-start"
              type="datetime-local"
              step={1}
              value={start}
              onChange={(e) => setStart(e.target.value)}
              disabled={actions.locked}
            />
            <button
              className="button small"
              disabled={actions.locked || !start}
            >
              Set
            </button>
          </div>
          <p className="soft small">
            {s.startSource === "file"
              ? "Read from the audio file itself. Some recorders write the time they stopped, so check it if photos look late."
              : s.startSource === "pin"
                ? "Worked out from the photo you lined up by ear."
                : s.startSource === "manual"
                  ? "Set by you."
                  : "Not known. Set it here, or open a photo and line it up by ear."}
          </p>
        </form>
      )}
      {needsZone && (
        <div className="field">
          <label className="label" htmlFor="photo-zone">
            Time zone the photos were taken in
          </label>
          <select
            id="photo-zone"
            value={s.photoTimezone}
            disabled={actions.locked}
            onChange={(e) => void patch({ photoTimezone: e.target.value })}
          >
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                UTC{zone}
              </option>
            ))}
          </select>
          <p className="soft small">
            Some of these photos don't say which time zone their clock was in.
          </p>
        </div>
      )}
    </div>
  );
}

export function Sources({
  s,
  config,
  player,
  actions,
  autoListen,
  hasDraft,
  recording,
  setRecording,
  onSettled,
  onPhoto,
  openNotes,
}: {
  s: Session;
  config: Config;
  player: Player;
  actions: Actions;
  autoListen: boolean;
  hasDraft: boolean;
  recording: boolean;
  setRecording: (active: boolean) => void;
  /** The recorder has nothing left to save for this notebook. */
  onSettled: () => void;
  onPhoto: (id: string) => void;
  openNotes: () => void;
}) {
  const [listening, setListening] = useState(autoListen || hasDraft);
  const [auto, setAuto] = useState(autoListen);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState<{
    done: number;
    total: number;
  } | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const [showAlign, setShowAlign] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const audioInput = useRef<HTMLInputElement>(null);
  const sample = s.mode === "fixture";
  const running = s.job.status === "running";
  const fetching = running && s.job.stage === "fetch";
  const frames = s.photos.filter((p) => p.placement.source === "frame");
  const showRecorder = !sample && !fetching && (!s.audio || listening);
  const [linkBusy, setLinkBusy] = useState(false);
  // A link that was tried for this notebook and did not come through.
  const linkFailed =
    !s.audio &&
    !running &&
    s.job.stage === "fetch" &&
    (s.job.status === "error" || s.job.status === "cancelled");
  async function bringLink(url: string, options: LinkOptions) {
    setLinkBusy(true);
    await actions.update(
      "Looking at the page",
      `/sessions/${s.id}/link`,
      "POST",
      { url, ...options },
      true,
    );
    setLinkBusy(false);
  }
  const ordered = useMemo(() => byTimeline(s.photos), [s.photos]);
  const placed = s.photos.filter((p) => p.placement.at !== null);
  const byClock = placed.filter(
    (p) => p.placement.source === "clock" || p.placement.source === "manual",
  );
  const fromVideo = frames.length;
  const byContent = placed.filter((p) => p.placement.source === "content");
  const untimed = s.photos.filter(
    (p) => p.placement.at === null && p.placement.reason.startsWith("no-"),
  );
  const outside = s.photos.filter(
    (p) => p.placement.reason === "before" || p.placement.reason === "after",
  );
  const timedPhotos = s.photos.filter(
    (p) => captureInstant(p, s.photoTimezone) !== null,
  );
  // Timed photos that all miss the recording almost always mean a wrong
  // clock or the wrong recording, not thirty stray photos.
  const allMiss =
    !!s.audio &&
    timedPhotos.length > 0 &&
    outside.length === timedPhotos.length;
  const needsStart =
    !!s.audio && !s.recordingSegments.length && timedPhotos.length > 0;
  const stale = !!s.notes && s.notes.evidenceRevision !== s.evidenceRevision;

  async function saveCapture(file: File, capture: CaptureMetadata) {
    const form = new FormData();
    form.append("capture", JSON.stringify(capture));
    form.append("audio", file);
    actions.apply(await api<Session>(`/sessions/${s.id}/audio`, "POST", form));
  }
  function importAudio(file: File | undefined) {
    if (!file) return;
    const form = new FormData();
    form.append("audio", file);
    void actions.update(
      "Bringing in the recording",
      `/sessions/${s.id}/audio`,
      "POST",
      form,
    );
  }
  async function addPhotos(list: File[]) {
    const files = list.filter(
      (f) => f.type.startsWith("image/") || IMAGE.test(f.name),
    );
    const skipped = list.length - files.length;
    const errors: string[] = skipped
      ? [
          `${skipped} file${skipped === 1 ? " wasn't a photo" : "s weren't photos"} and ${skipped === 1 ? "was" : "were"} skipped.`,
        ]
      : [];
    setProblems([]);
    if (!files.length) return setProblems(errors);
    await actions.run("Adding photos", async () => {
      setUploading({ done: 0, total: files.length });
      // One at a time: the notebook file is rewritten after each photo.
      for (const [i, file] of files.entries()) {
        const form = new FormData();
        form.append("photo", file);
        try {
          actions.apply(
            await api<Session>(`/sessions/${s.id}/photos`, "POST", form),
          );
        } catch (e) {
          errors.push(
            `${file.name}: ${e instanceof Error ? e.message : "couldn't be added."}`,
          );
        }
        setUploading({ done: i + 1, total: files.length });
      }
    });
    setUploading(null);
    setProblems(errors);
  }

  const weaveLabel = !s.notes
    ? "Weave my notes"
    : stale
      ? "Weave again"
      : "Weave again from scratch";
  const canWeave =
    !!s.audio && !sample && !recording && !actions.locked && config.configured;
  const weave = () =>
    actions.update("Starting", `/sessions/${s.id}/weave`, "POST");
  const interrupted =
    !!s.audio && (s.job.status === "error" || s.job.status === "cancelled");
  const startGuess = timedPhotos.length
    ? Math.min(...timedPhotos.map((p) => captureInstant(p, s.photoTimezone)!)) -
      60000
    : Date.now();

  return (
    <div className="sources">
      {running && (
        <WeaveProgress
          s={s}
          cancel={() =>
            void actions.update("Stopping", `/sessions/${s.id}/cancel`, "POST")
          }
        />
      )}

      {/* 1. The recording */}
      <section className="card" aria-labelledby="recording-title">
        <header className="card-head">
          <span className="step">1</span>
          <div>
            <h2 id="recording-title">The recording</h2>
            {s.audio ? (
              <p className="soft">
                {lengthLabel(s.audio.duration)}
                {s.recordingStart &&
                  ` · ${dayLabel(s.recordingStart)}, started ${timeOfDay(Date.parse(s.recordingStart))}`}
                {s.audio.parts.length > 1 && ` · ${s.audio.parts.length} parts`}
                {s.marks.length > 0 &&
                  ` · ${s.marks.length} flagged moment${s.marks.length === 1 ? "" : "s"}`}
                {s.typed.length > 0 &&
                  ` · ${s.typed.length} line${s.typed.length === 1 ? "" : "s"} typed`}
                {s.audio.parts.some((p) => p.processing) &&
                  " · voice clean-up on"}
                {s.link?.captions &&
                  ` · transcript from the video's ${s.link.captions === "auto" ? "automatic " : ""}captions`}
                {s.link && (
                  <>
                    {" · from "}
                    <a href={s.link.url} target="_blank" rel="noreferrer">
                      {s.link.site}
                      {s.link.author && `, ${s.link.author}`}
                    </a>
                  </>
                )}
              </p>
            ) : (
              <p className="soft">
                {fetching && s.link
                  ? `Coming from ${s.link.site}${s.link.author && `, ${s.link.author}`}.`
                  : "Let TalkWeave listen while you watch the talks. While it does, this page is a plain notepad you can type in."}
              </p>
            )}
          </div>
          {s.audio && !sample && !showRecorder && !s.link && (
            <button
              className="button small"
              disabled={
                actions.locked || s.audio.duration >= LIMITS.audioSeconds - 5
              }
              onClick={() => {
                player.pause();
                setAuto(true);
                setListening(true);
              }}
            >
              <Mic size={15} />
              Listen some more
            </button>
          )}
        </header>
        {showRecorder && (
          <Recorder
            sessionId={s.id}
            title={s.title}
            autoStart={auto}
            append={!!s.audio}
            room={LIMITS.audioSeconds - (s.audio?.duration ?? 0)}
            disabled={actions.locked && !recording}
            canAsk={config.configured}
            onActive={setRecording}
            onSave={saveCapture}
            onDone={() => {
              setListening(false);
              setAuto(false);
              onSettled();
            }}
            onCancel={s.audio ? () => setListening(false) : undefined}
          />
        )}
        {linkFailed && (
          <p className="notice warn" role="alert">
            <AlertCircle size={16} />
            <span>
              {s.job.error || "The link couldn't be brought in."}
              {s.link && ` (“${s.link.title}”)`}
            </span>
          </p>
        )}
        {!s.audio && !sample && !recording && !fetching && (
          <div className="or-import">
            <span>Already recorded it on your phone or a voice recorder?</span>
            <button
              className="button small"
              disabled={actions.locked}
              onClick={() => audioInput.current?.click()}
            >
              <FileAudio size={15} />
              Bring a recording
            </button>
            <input
              ref={audioInput}
              type="file"
              hidden
              aria-label="Recording file"
              accept="audio/*,video/mp4,video/quicktime,.m4a,.mp3,.wav,.webm,.ogg,.flac,.aac,.caf"
              onChange={(e) => {
                importAudio(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </div>
        )}
        {!s.audio && !sample && !recording && !fetching && (
          <div className="or-link">
            <span>
              Or is it on the web? Paste the link to the video, or to an
              article.
            </span>
            <LinkForm
              key={s.link?.url || ""}
              submit={(url, options) => void bringLink(url, options)}
              busy={linkBusy}
              disabled={actions.locked && !linkBusy}
              available={config.links}
              label={
                linkFailed
                  ? "Try again"
                  : config.configured
                    ? "Get the notes"
                    : "Bring it in"
              }
              initial={linkFailed ? s.link?.url : ""}
            />
          </div>
        )}
        {s.audio && (
          <>
            <Timeline s={s} player={player} size="large" onPhoto={onPhoto} />
            <p className="soft small legend">
              Click anywhere on the line to listen from there.
              {placed.length > 0 &&
                " Each photo sits at the moment you took it."}
            </p>
            {s.typed.length > 0 && (
              <div className="typed-card">
                <span className="label">What you typed</span>
                <TypedLines notes={s.typed} play={player.playFrom} />
              </div>
            )}
            {s.asks.length > 0 && (
              <div className="typed-card">
                <span className="label">What you asked</span>
                <AskLines asks={s.asks} play={player.playFrom} />
              </div>
            )}
          </>
        )}
        {s.captureWarnings.map((warning) => (
          <p className="notice warn" key={warning}>
            <AlertCircle size={16} />
            <span>{warning}</span>
          </p>
        ))}
        {!config.ffmpeg && (
          <p className="notice warn">
            <AlertCircle size={16} />
            <span>
              FFmpeg isn't installed, so recordings can't be saved. Install it
              (for example `brew install ffmpeg`) and restart TalkWeave.
            </span>
          </p>
        )}
      </section>

      {/* 2. Photos */}
      <section
        className={"card" + (dragging ? " dropping" : "")}
        aria-labelledby="photos-title"
        onDragOver={(e) => {
          if (sample || !e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node))
            setDragging(false);
        }}
        onDrop={(e) => {
          if (sample) return;
          e.preventDefault();
          setDragging(false);
          if (!actions.locked) void addPhotos([...e.dataTransfer.files]);
        }}
      >
        <header className="card-head">
          <span className="step">2</span>
          <div>
            <h2 id="photos-title">Your photos</h2>
            <p className="soft">
              {s.photos.length
                ? [
                    `${s.photos.length} photo${s.photos.length === 1 ? "" : "s"}`,
                    s.audio && byClock.length
                      ? `${byClock.length} placed by the time taken`
                      : "",
                    fromVideo ? `${fromVideo} taken from the video` : "",
                    byContent.length
                      ? `${byContent.length} matched by what ${byContent.length === 1 ? "it shows" : "they show"}`
                      : "",
                    untimed.length
                      ? `${untimed.length} without a usable time`
                      : "",
                    outside.length
                      ? `${outside.length} taken outside the recording`
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : s.link
                  ? "Took screenshots of the slides while watching? Add them here; each one is matched to the moment it shows."
                  : "Snap slides with your phone's camera as usual. Add them here afterwards, whenever suits."}
            </p>
          </div>
          {!sample && s.photos.length > 0 && (
            <button
              className="button small"
              disabled={actions.locked || s.photos.length >= LIMITS.photos}
              onClick={() => photoInput.current?.click()}
            >
              <ImagePlus size={15} />
              Add more
            </button>
          )}
        </header>
        <input
          ref={photoInput}
          type="file"
          hidden
          multiple
          aria-label="Photo files"
          accept="image/jpeg,image/png,image/heic,image/heif,.jpg,.jpeg,.png,.heic,.heif"
          onChange={(e) => {
            void addPhotos([...(e.target.files || [])]);
            e.target.value = "";
          }}
        />
        {!s.photos.length && !sample && (
          <button
            className="dropzone"
            disabled={actions.locked}
            onClick={() => photoInput.current?.click()}
          >
            <ImagePlus size={26} />
            <strong>Drop photos here, or choose them</strong>
            <span>
              {s.link
                ? "Optional. A recording from the web has no clock to line photos up against, so each picture is placed by what it shows when you weave."
                : "Straight from your phone works best (AirDrop, cable, iCloud or Google Photos): the original files carry the time each was taken, which is how they find their place in the recording."}
            </span>
          </button>
        )}
        {uploading && (
          <p className="soft small" role="status">
            <LoaderCircle className="spin" size={14} /> Adding photo{" "}
            {Math.min(uploading.total, uploading.done + 1)} of {uploading.total}
            …
          </p>
        )}
        {problems.length > 0 && (
          <div className="notice warn" role="alert">
            <AlertCircle size={16} />
            <ul>
              {problems.map((problem, i) => (
                <li key={i}>{problem}</li>
              ))}
            </ul>
          </div>
        )}
        {needsStart && !sample && (
          <div className="notice">
            <AlertCircle size={16} />
            <div>
              <strong>When did this recording start?</strong>
              <p>
                The file doesn't say, so your photos can't be placed by time
                yet. Set the start below, or open a photo and line it up by ear.
              </p>
              <form
                className="button-row"
                onSubmit={(e) => {
                  e.preventDefault();
                  const value = new FormData(e.currentTarget).get(
                    "start",
                  ) as string;
                  if (value)
                    void actions.update(
                      "Lining up photos",
                      `/sessions/${s.id}`,
                      "PATCH",
                      {
                        recordingStart: new Date(value).toISOString(),
                      },
                    );
                }}
              >
                <input
                  name="start"
                  type="datetime-local"
                  step={1}
                  defaultValue={localInput(startGuess)}
                  aria-label="Recording start time"
                />
                <button className="button small" disabled={actions.locked}>
                  Set start
                </button>
              </form>
            </div>
          </div>
        )}
        {allMiss && !needsStart && (
          <p className="notice warn">
            <AlertCircle size={16} />
            <span>
              None of these photos were taken while this recording was running,
              going by their clocks. If they belong to it, open one and line it
              up by ear, or check the times under “Photos in the wrong place?”.
            </span>
          </p>
        )}
        {s.photos.length > 0 && (
          <ul className="photo-grid">
            {ordered.map((photo) => (
              <li key={photo.id}>
                <button
                  onClick={() => onPhoto(photo.id)}
                  aria-label={`Open ${photo.analysis?.title || photo.name}`}
                >
                  <img src={mediaUrl(s, photo.display)} alt="" loading="lazy" />
                  <span
                    className={
                      "badge " +
                      (photo.placement.at === null
                        ? "off"
                        : photo.placement.source)
                    }
                  >
                    {placementLabel(photo)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {s.photos.length > 0 && s.audio && !sample && (
          <>
            <button
              className="link disclosure"
              aria-expanded={showAlign}
              onClick={() => setShowAlign((v) => !v)}
            >
              <ChevronDown size={14} />
              Photos in the wrong place?
            </button>
            {showAlign && <Alignment s={s} actions={actions} />}
          </>
        )}
        {untimed.length > 0 && !s.notes && (
          <p className="soft small">
            Photos without a time (screenshots, or ones sent through a chat app)
            are matched to the talk by what they show when you weave.
          </p>
        )}
      </section>

      {/* 3. Weave */}
      {!running && (
        <section className="card weave" aria-labelledby="weave-title">
          <header className="card-head">
            <span className="step">3</span>
            <div>
              <h2 id="weave-title">
                {s.notes && !stale
                  ? "Your notes are ready"
                  : "Weave them together"}
              </h2>
              <p className="soft">
                {sample
                  ? "This sample was written by hand so you can explore without a microphone or a key."
                  : s.notes && !stale
                    ? `Woven ${new Date(s.notes.generatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}.`
                    : stale
                      ? "The recording, photos or transcript changed since the notes were written."
                      : s.audio
                        ? "Splits the recording into talks and writes notes for each, with your photos at the moments you took them."
                        : "Once there's a recording, this turns it and your photos into notes, talk by talk."}
              </p>
            </div>
          </header>
          {interrupted && (
            <p className="notice warn" role="alert">
              <AlertCircle size={16} />
              <span>
                {s.job.status === "cancelled"
                  ? "Weaving was stopped."
                  : s.job.error || "Weaving didn't finish."}{" "}
                Finished parts are kept, so picking it up again doesn't repeat
                them.
              </span>
            </p>
          )}
          {!config.configured && !sample && (
            <p className="notice">
              <AlertCircle size={16} />
              <span>
                Weaving needs an OpenAI key. Add <code>OPENAI_API_KEY</code> to
                the <code>.env</code> file in the TalkWeave folder and restart.
                Recording and adding photos work without it.
              </span>
            </p>
          )}
          <div className="button-row">
            {s.notes && (
              <button
                className={stale ? "button" : "primary"}
                onClick={openNotes}
              >
                Read the notes
              </button>
            )}
            {!sample && (
              <button
                className={s.notes && !stale ? "button" : "primary big"}
                disabled={!canWeave}
                onClick={() => void weave()}
              >
                <Sparkles size={17} />
                {interrupted && !s.notes
                  ? "Pick up where it stopped"
                  : weaveLabel}
              </button>
            )}
          </div>
          {!sample && s.audio && !s.notes && (
            <p className="soft small">
              {s.photos.length
                ? "The audio and photos are sent to OpenAI to be transcribed and read. Nothing else leaves this computer."
                : "No photos yet. You can weave now and add them later, or add them first for richer notes."}
              {s.audio.duration > 0 &&
                ` Usually takes ${s.audio.duration > 1800 ? "several minutes" : s.audio.duration > 180 ? "a few minutes" : "about a minute"}.`}
            </p>
          )}
          {!sample && s.notes && (
            <p className="soft small">
              Weaving again rewrites the notes. What you wrote under “My notes”
              is carried over, and the previous version can be brought back.
            </p>
          )}
        </section>
      )}
      <p className="soft small foot">
        Everything in this notebook is stored on this computer, in the TalkWeave
        folder.
      </p>
    </div>
  );
}
