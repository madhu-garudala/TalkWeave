import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  Download,
  Flag,
  LoaderCircle,
  Mic,
  Moon,
  Pause,
  Play,
  Square,
  Trash2,
} from "lucide-react";
import type {
  AskNote,
  AskReply,
  CaptureMetadata,
  RecordingSegment,
} from "../shared/types";
import { ASK_LIMITS, LIMITS, clock } from "../shared/types";
import { api } from "./api";
import { MicOption, micProcessing } from "./ui";
import { stampLines, typedNotes } from "../shared/notepad";
import {
  createRecording,
  deleteRecording,
  readRecording,
  saveRecording,
  type RecordingDraft,
} from "./recording-store";

type State =
  | "loading"
  | "idle"
  | "requesting"
  | "starting"
  | "recording"
  | "paused"
  | "stopping"
  | "saving"
  | "failed";
const BUSY: State[] = [
  "requesting",
  "starting",
  "recording",
  "paused",
  "stopping",
  "saving",
];
const formats = [
  "audio/webm;codecs=opus",
  "audio/mp4",
  "audio/ogg;codecs=opus",
  "audio/webm",
];
const MAX_BYTES = 380 * 1024 * 1024;
/** How far back an Ask reads: seconds, or null for everything so far. */
const SPANS: [number | null, string][] = [
  [180, "the last 3 minutes"],
  [300, "the last 5 minutes"],
  [null, "everything so far"],
];
const ASK_TOLD = "talkweave-ask-told";
const told = () => {
  try {
    return localStorage.getItem(ASK_TOLD) === "1";
  } catch {
    return false;
  }
};

export function Recorder({
  sessionId,
  title,
  autoStart,
  append,
  room,
  disabled,
  canAsk,
  onActive,
  onSave,
  onDone,
  onCancel,
}: {
  sessionId: string;
  /** The notebook's name, shown at the top of the notepad. */
  title: string;
  /** Begin listening as soon as the panel opens (the user already asked to). */
  autoStart: boolean;
  /** This recording continues an earlier one in the same notebook. */
  append: boolean;
  /** Seconds of audio this notebook can still take. */
  room: number;
  disabled: boolean;
  /** A key is set, so a question can be asked while listening. */
  canAsk: boolean;
  onActive: (active: boolean) => void;
  onSave: (file: File, capture: CaptureMetadata) => Promise<void>;
  onDone: () => void;
  onCancel?: () => void;
}) {
  const [state, setState] = useState<State>("loading");
  const [elapsed, setElapsed] = useState(0);
  const [level, setLevel] = useState(0);
  const [message, setMessage] = useState("");
  const [dim, setDim] = useState(false);
  const [menu, setMenu] = useState(false);
  const [text, setText] = useState("");
  const [flagged, setFlagged] = useState(0);
  const [recovered, setRecovered] = useState(false);
  // Another tab has this notebook's recorder; this one waits its turn.
  const [elsewhere, setElsewhere] = useState(false);
  // The app refused the recording itself, so sending it again cannot help.
  const [refused, setRefused] = useState(false);
  const [url, setUrl] = useState("");
  // Ask: closed and silent until the person opens it and presses something.
  const [askOpen, setAskOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [span, setSpan] = useState(0);
  const [asking, setAsking] = useState("");
  const [reply, setReply] = useState<(AskReply & { question: string }) | null>(
    null,
  );
  const [askError, setAskError] = useState("");
  const [askTold, setAskTold] = useState(told);
  const [kept, setKept] = useState(false);
  const askAbort = useRef<AbortController | null>(null);
  const stateRef = useRef<State>("loading");
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const draft = useRef<RecordingDraft | null>(null);
  const chunks = useRef<Blob[]>([]);
  const pending = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);
  const requestVersion = useRef(0);
  const context = useRef<AudioContext | null>(null);
  const analyser = useRef<AnalyserNode | null>(null);
  const source = useRef<MediaStreamAudioSourceNode | null>(null);
  // The open stretch of capture: where it began on the wall clock, on the
  // monotonic clock, and in the audio.
  const interval = useRef<{ wall: number; mono: number; media: number } | null>(
    null,
  );
  const beat = useRef<{ wall: number; mono: number } | null>(null);
  const duration = useRef(0);
  const wakeLock = useRef<WakeLockSentinel | null>(null);
  const retry = useRef(0);
  // The notepad: its lines, and the moment each was begun.
  const pad = useRef<HTMLTextAreaElement>(null);
  const written = useRef<{ lines: string[]; stamps: (number | null)[] }>({
    lines: [""],
    stamps: [null],
  });
  const typing = useRef(0);
  const menuOpen = useRef(false);
  menuOpen.current = menu;
  const callbacks = useRef({ onActive, onSave, onDone });
  callbacks.current = { onActive, onSave, onDone };
  const supported =
    typeof MediaRecorder !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia &&
    window.isSecureContext;

  function transition(value: State) {
    stateRef.current = value;
    if (mounted.current) setState(value);
    callbacks.current.onActive(BUSY.includes(value));
  }
  function warn(text: string) {
    if (mounted.current) setMessage(text);
    if (draft.current && !draft.current.warnings.includes(text))
      draft.current.warnings.push(text);
  }
  const currentSeconds = () =>
    duration.current +
    (interval.current ? (performance.now() - interval.current.mono) / 1000 : 0);
  function intervalsSnapshot(): RecordingSegment[] {
    const values = draft.current?.intervals || [];
    const active = interval.current;
    if (!active) return [...values];
    const length = (performance.now() - active.mono) / 1000;
    return [
      ...values,
      {
        wallStart: new Date(active.wall).toISOString(),
        wallEnd: new Date(active.wall + length * 1000).toISOString(),
        mediaStart: active.media,
        mediaEnd: active.media + length,
      },
    ];
  }
  const snapshot = (): RecordingDraft => ({
    ...draft.current!,
    intervals: intervalsSnapshot(),
    elapsed: currentSeconds(),
  });
  function closeInterval() {
    if (!interval.current || !draft.current) return;
    draft.current.intervals = intervalsSnapshot();
    duration.current = currentSeconds();
    interval.current = null;
    draft.current.elapsed = duration.current;
  }
  function openInterval() {
    interval.current = {
      wall: Date.now(),
      mono: performance.now(),
      media: duration.current,
    };
    beat.current = { wall: Date.now(), mono: performance.now() };
  }
  function queueSave(chunk?: { index: number; blob: Blob }) {
    const value = snapshot();
    pending.current = pending.current
      .then(() => saveRecording(value, chunk))
      .catch(() => {
        // Keep listening: the audio is still in memory and will be saved to
        // the notebook at the end. Only the crash safety net is gone.
        warn(
          "This browser's storage is full, so the recording is only held in this tab until you finish. Don't close or reload it.",
        );
      });
  }
  async function keepAwake() {
    try {
      if (document.visibilityState !== "visible" || wakeLock.current) return;
      const lock = await navigator.wakeLock.request("screen");
      wakeLock.current = lock;
      // The browser drops the lock whenever the tab is hidden; it is taken
      // again when the tab comes back.
      lock.addEventListener("release", () => {
        if (wakeLock.current === lock) wakeLock.current = null;
      });
    } catch {
      /* Optional: not every browser can hold the screen awake. */
    }
  }
  function release() {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    void context.current?.close().catch(() => {});
    context.current = null;
    analyser.current = null;
    source.current = null;
    void wakeLock.current?.release().catch(() => {});
    wakeLock.current = null;
    if (mounted.current) setLevel(0);
  }
  function stop(interrupted = false) {
    const r = recorder.current;
    if (interrupted && draft.current) draft.current.interrupted = true;
    if (!r || r.state === "inactive") return;
    closeInterval();
    transition("stopping");
    try {
      r.stop();
    } catch {
      release();
      void upload();
    }
  }
  function recordingFile() {
    const mime = draft.current?.mimeType || "audio/webm";
    const extension = mime.includes("mp4")
      ? "m4a"
      : mime.includes("ogg")
        ? "ogg"
        : "webm";
    return new File(
      chunks.current,
      `talkweave-${draft.current!.id}.${extension}`,
      { type: mime },
    );
  }
  /** Hand the finished recording to the notebook. Retries until it lands. */
  async function upload() {
    if (!draft.current || !chunks.current.length) {
      await deleteRecording(sessionId).catch(() => {});
      transition("idle");
      return;
    }
    transition("saving");
    setRefused(false);
    window.clearTimeout(retry.current);
    try {
      await pending.current;
      const {
        id,
        startedAt,
        intervals,
        interrupted,
        warnings,
        marks,
        typed,
        asks,
        processing,
      } = draft.current;
      await callbacks.current.onSave(recordingFile(), {
        id,
        startedAt,
        intervals,
        interrupted,
        warnings,
        marks,
        typed,
        asks,
        processing,
      });
      await deleteRecording(sessionId).catch(() => {});
      if (!mounted.current) return;
      transition("idle");
      callbacks.current.onDone();
    } catch (error) {
      if (!mounted.current) return;
      // The notebook is full or gone, or the file was turned down: the same
      // upload would be turned down again, so stop and say what to do.
      const final = [400, 404, 413].includes(
        (error as { status?: number })?.status ?? 0,
      );
      setRefused(final);
      setMessage(
        (error instanceof Error
          ? error.message
          : "Couldn't save the recording.") +
          (final
            ? " Your audio is still in this browser. Download a copy to keep it, then discard it here."
            : " Your audio is safe in this browser and will be saved as soon as the app responds."),
      );
      setUrl((old) => {
        if (old) URL.revokeObjectURL(old);
        return URL.createObjectURL(recordingFile());
      });
      transition("failed");
      if (!final)
        retry.current = window.setTimeout(() => {
          if (mounted.current && stateRef.current === "failed") void upload();
        }, 5000);
    }
  }

  useEffect(() => {
    mounted.current = true;
    // React runs effects twice in development; only the surviving run may
    // touch the microphone.
    let current = true;
    const recover = () =>
      void readRecording(sessionId)
        .then((result) => {
          if (!current) return;
          // Left by a tab that closed before the first second was stored.
          if (result.draft && !result.chunks.length)
            void deleteRecording(sessionId).catch(() => {});
          if (result.draft && result.chunks.length) {
            // Audio from a tab that closed, crashed or reloaded mid-recording.
            draft.current = result.draft;
            chunks.current = result.chunks;
            duration.current = result.draft.elapsed;
            setElapsed(result.draft.elapsed);
            if (result.draft.status !== "ready") {
              draft.current.interrupted = true;
              draft.current.status = "interrupted";
              setRecovered(true);
            }
            void upload();
          } else {
            transition("idle");
            if (autoStart) void start();
          }
        })
        .catch(() => {
          if (!current) return;
          transition("idle");
          if (autoStart) void start();
        });
    // One tab at a time owns a notebook's recording. A second tab that
    // "recovered" a draft still being written would save a short copy, and
    // the full recording would then be taken for a repeat and dropped.
    const waiting = new AbortController();
    let unlock = () => {};
    let slow = 0;
    if (navigator.locks) {
      slow = window.setTimeout(() => current && setElsewhere(true), 400);
      void navigator.locks
        .request(
          `talkweave-recording-${sessionId}`,
          { signal: waiting.signal },
          () => {
            window.clearTimeout(slow);
            if (!current) return;
            setElsewhere(false);
            recover();
            return new Promise<void>((done) => (unlock = done));
          },
        )
        .catch(() => {});
    } else recover();
    const unload = (e: BeforeUnloadEvent) => {
      if (BUSY.includes(stateRef.current)) {
        e.preventDefault();
        e.returnValue = "";
      }
    };
    const visible = () => {
      if (stateRef.current === "recording") void keepAwake();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setDim(false);
      setMenu(false);
      pad.current?.focus();
    };
    const outside = (e: PointerEvent) => {
      if (!(e.target as HTMLElement | null)?.closest?.(".rec")) setMenu(false);
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("visibilitychange", visible);
    document.addEventListener("pointerdown", outside);
    window.addEventListener("keydown", key);
    return () => {
      current = false;
      window.clearTimeout(slow);
      waiting.abort();
      unlock();
      mounted.current = false;
      requestVersion.current++;
      window.clearTimeout(retry.current);
      window.clearTimeout(typing.current);
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("visibilitychange", visible);
      document.removeEventListener("pointerdown", outside);
      window.removeEventListener("keydown", key);
      askAbort.current?.abort();
      if (recorder.current && recorder.current.state !== "inactive") stop(true);
      release();
      callbacks.current.onActive(false);
    };
    // The recorder belongs to one notebook for its whole life.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (state !== "recording" && state !== "paused") return;
    const timer = window.setInterval(() => {
      const now = { wall: Date.now(), mono: performance.now() };
      // If the wall clock jumped ahead of the stopwatch, the computer slept:
      // nothing was recorded in between, so start a new stretch of capture.
      if (
        stateRef.current === "recording" &&
        beat.current &&
        interval.current
      ) {
        const gap =
          now.wall - beat.current.wall - (now.mono - beat.current.mono);
        if (gap > 3000) {
          closeInterval();
          openInterval();
          warn(
            `This computer went to sleep for about ${Math.max(1, Math.round(gap / 60000))} min. Nothing was recorded during that time.`,
          );
          queueSave();
        }
      }
      beat.current = now;
      const seconds = currentSeconds();
      // Whole seconds, so the notepad is not redrawn ten times a second.
      setElapsed(Math.floor(seconds));
      // The level only shows in the controls, so only measure it for them.
      if (
        stateRef.current === "recording" &&
        analyser.current &&
        menuOpen.current &&
        !document.hidden
      ) {
        const values = new Uint8Array(analyser.current.fftSize);
        analyser.current.getByteTimeDomainData(values);
        const rms = Math.sqrt(
          values.reduce((n, v) => n + ((v - 128) / 128) ** 2, 0) /
            values.length,
        );
        // Rise at once, fall gently, so speech reads as movement, not flicker.
        setLevel((previous) => Math.max(Math.min(1, rms * 7), previous * 0.75));
      } else setLevel(0);
      // Two seconds short: the decoded audio can run a little longer than
      // the stopwatch, and the notebook refuses anything over its limit.
      if (seconds >= Math.min(LIMITS.audioSeconds, room) - 2) {
        warn(
          "That's the longest a single notebook can hold, so listening stopped.",
        );
        stop();
      }
    }, 100);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  async function start() {
    if (!supported || BUSY.includes(stateRef.current)) return;
    setMessage("");
    setRecovered(false);
    transition("requesting");
    const version = ++requestVersion.current;
    const stale = () => !mounted.current || version !== requestVersion.current;
    try {
      // A talk is far from the microphone. Voice-call processing treats
      // distant speech as noise and may thin it out, so it is off unless
      // the person turned it on to compare the two in a real room.
      const processing = micProcessing();
      const media = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: processing,
          noiseSuppression: processing,
          autoGainControl: true,
        },
        video: false,
      });
      if (stale()) return media.getTracks().forEach((t) => t.stop());
      transition("starting");
      stream.current = media;
      const mimeType = formats.find((t) => MediaRecorder.isTypeSupported(t));
      const r = new MediaRecorder(media, {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 64000,
      });
      recorder.current = r;
      chunks.current = [];
      duration.current = 0;
      setElapsed(0);
      setFlagged(0);
      setText("");
      setMenu(false);
      setAskOpen(false);
      setReply(null);
      setAskError("");
      setQuestion("");
      written.current = { lines: [""], stamps: [null] };
      draft.current = {
        id: crypto.randomUUID(),
        sessionId,
        startedAt: new Date().toISOString(),
        intervals: [],
        interrupted: false,
        warnings: [],
        marks: [],
        typed: [],
        asks: [],
        processing,
        mimeType: r.mimeType || mimeType || "audio/webm",
        status: "recording",
        bytes: 0,
        chunkCount: 0,
        elapsed: 0,
      };
      await deleteRecording(sessionId).catch(() => {});
      await createRecording(draft.current).catch(() =>
        warn(
          "This browser won't store the recording as it goes, so it is only held in this tab until you finish. Don't close or reload it.",
        ),
      );
      if (stale()) {
        media.getTracks().forEach((t) => t.stop());
        return void deleteRecording(sessionId).catch(() => {});
      }
      try {
        const ctx = new AudioContext();
        context.current = ctx;
        const a = ctx.createAnalyser();
        // About 85 ms of sound per reading: nearly everything since the last one.
        a.fftSize = 4096;
        source.current = ctx.createMediaStreamSource(media);
        source.current.connect(a);
        analyser.current = a;
        await ctx.resume();
      } catch {
        /* The level meter is a nicety; recording works without it. */
      }
      if (stale()) {
        media.getTracks().forEach((t) => t.stop());
        return void deleteRecording(sessionId).catch(() => {});
      }
      r.onstart = () => {
        duration.current = 0;
        openInterval();
        draft.current!.startedAt = new Date(
          interval.current!.wall,
        ).toISOString();
        transition("recording");
        void keepAwake();
        queueSave();
      };
      r.onpause = () => {
        closeInterval();
        draft.current!.status = "paused";
        transition("paused");
        queueSave();
      };
      r.onresume = () => {
        openInterval();
        draft.current!.status = "recording";
        transition("recording");
        queueSave();
      };
      r.ondataavailable = (e) => {
        if (!e.data.size || !draft.current) return;
        const index = chunks.current.length;
        chunks.current.push(e.data);
        draft.current.bytes += e.data.size;
        draft.current.chunkCount = chunks.current.length;
        queueSave({ index, blob: e.data });
        if (draft.current.bytes > MAX_BYTES) {
          warn("This recording reached its size limit, so listening stopped.");
          stop();
        }
      };
      r.onerror = () => {
        warn(
          "The recorder hit an error and stopped. Everything up to that point is kept.",
        );
        stop(true);
      };
      r.onstop = () => {
        if (stateRef.current !== "stopping") {
          draft.current!.interrupted = true;
          warn(
            "Listening ended unexpectedly. Everything up to that point is kept.",
          );
        }
        closeInterval();
        release();
        draft.current!.status = draft.current!.interrupted
          ? "interrupted"
          : "ready";
        queueSave();
        if (mounted.current) {
          setElapsed(duration.current);
          void upload();
        }
      };
      for (const track of media.getAudioTracks()) {
        track.onended = () => {
          if (r.state !== "inactive") {
            warn(
              "The microphone was disconnected, so listening stopped. Everything up to that point is kept.",
            );
            stop(true);
          }
        };
        // A system-level mute is usually brief (another app, a device
        // switch). Say so, but keep going: stopping would lose the talk.
        track.onmute = () => {
          if (r.state === "recording")
            warn(
              "The microphone is muted by the system, so silence is being recorded. Check your input device.",
            );
        };
        track.onunmute = () => mounted.current && setMessage("");
      }
      r.start(1000);
    } catch (error) {
      if (version !== requestVersion.current) return;
      release();
      recorder.current = null;
      await deleteRecording(sessionId).catch(() => {});
      draft.current = null;
      transition("idle");
      const name = error instanceof DOMException ? error.name : "";
      setMessage(
        name === "NotAllowedError"
          ? "The browser blocked the microphone. Allow it for this page (the icon in the address bar), then start again."
          : name === "NotFoundError"
            ? "No microphone was found. Plug one in or check your sound settings, then start again."
            : name === "NotReadableError"
              ? "Another app is holding the microphone. Close it, then start again."
              : "Listening couldn't start. Check the microphone permission for this page and try again.",
      );
    }
  }
  function flag() {
    if (stateRef.current !== "recording" || !draft.current) return;
    const at = currentSeconds();
    // Ignore a double tap.
    if (at - (draft.current.marks.at(-1) ?? -10) < 2) return;
    draft.current.marks.push(at);
    setFlagged(draft.current.marks.length);
    queueSave();
  }
  /** Each line of the notepad is kept with the moment it was begun. */
  function write(value: string) {
    setText(value);
    if (!draft.current) return;
    const lines = value.split("\n");
    const stamps = stampLines(
      written.current.lines,
      written.current.stamps,
      lines,
      currentSeconds(),
    );
    written.current = { lines, stamps };
    draft.current.typed = typedNotes(lines, stamps);
    // Kept in the browser as you go, like the audio, a moment after you pause.
    window.clearTimeout(typing.current);
    typing.current = window.setTimeout(() => {
      if (draft.current && BUSY.includes(stateRef.current)) queueSave();
    }, 700);
  }
  /**
   * Ask about the talk so far. This is the one moment before Weave at which
   * anything leaves the computer, and only because the person pressed it.
   */
  async function ask(kind: AskNote["kind"]) {
    const text = question.trim();
    if (asking || !draft.current || (kind === "ask" && !text)) return;
    const [seconds, label] = SPANS[span];
    const at = currentSeconds();
    setAskError("");
    setReply(null);
    setKept(false);
    if (at < 10)
      return setAskError(
        "There isn't enough of the talk yet. Try in a moment.",
      );
    setAsking(`Sending ${label}…`);
    try {
      localStorage.setItem(ASK_TOLD, "1");
    } catch {
      /* Then it is simply said again next time. */
    }
    const controller = new AbortController();
    askAbort.current = controller;
    try {
      // Ask the recorder for what it is holding, so the last second is in.
      if (recorder.current && recorder.current.state !== "inactive") {
        recorder.current.requestData();
        await new Promise((done) => window.setTimeout(done, 300));
      }
      const form = new FormData();
      form.append(
        "meta",
        JSON.stringify({
          captureId: draft.current.id,
          elapsed: currentSeconds(),
          window: seconds,
          kind,
          question: kind === "ask" ? text : "",
          marks: draft.current.marks,
          typed: draft.current.typed,
        }),
      );
      form.append("audio", recordingFile());
      const answer = await api<AskReply>(
        `/sessions/${sessionId}/ask`,
        "POST",
        form,
        true,
        controller.signal,
      );
      if (!mounted.current || controller.signal.aborted || !draft.current)
        return;
      setReply({ ...answer, question: kind === "ask" ? text : "" });
      setAskTold(true);
      if (kind === "ask") setQuestion("");
      // Kept with the recording, so it shows up later under this talk.
      if (draft.current.asks!.length < ASK_LIMITS.turns) {
        draft.current.asks!.push({
          at,
          kind,
          question: kind === "ask" ? text : "",
          answer: answer.lines.join("\n").slice(0, ASK_LIMITS.answer),
        });
        queueSave();
      }
    } catch (error) {
      if (mounted.current && !controller.signal.aborted)
        setAskError(
          error instanceof Error ? error.message : "No answer came back.",
        );
    } finally {
      if (askAbort.current === controller) askAbort.current = null;
      if (mounted.current) setAsking("");
    }
  }
  /** Copy the reply into the notepad as lines of the person's own. */
  function keep() {
    if (!reply) return;
    const lines =
      reply.kind === "suggest"
        ? reply.lines.map((line) => "? " + line)
        : [`Q: ${reply.question}`, `A: ${reply.lines.join(" ")}`];
    write(
      (text && !text.endsWith("\n") ? text + "\n" : text) +
        lines.join("\n") +
        "\n",
    );
    setKept(true);
  }
  function closeAsk() {
    askAbort.current?.abort();
    setAskOpen(false);
    setReply(null);
    setAskError("");
    pad.current?.focus();
  }
  function leaveDim() {
    setDim(false);
    pad.current?.focus();
  }
  async function discard() {
    if (!window.confirm("Throw this recording away? This can't be undone."))
      return;
    window.clearTimeout(retry.current);
    await deleteRecording(sessionId).catch(() => {});
    chunks.current = [];
    draft.current = null;
    setMessage("");
    transition("idle");
  }

  const live = state === "recording";
  const active = live || state === "paused";
  const alert = message && (
    <p className="notice warn" role="alert">
      <AlertCircle size={17} />
      <span>{message}</span>
    </p>
  );
  return (
    <section className={"recorder is-" + state} aria-label="Listening">
      {!supported ? (
        <div className="recorder-rest">
          <p className="notice warn">
            <AlertCircle size={17} />
            This browser can't record here. Open TalkWeave in Chrome, Edge,
            Safari or Firefox at its localhost address, or bring a recording you
            made elsewhere.
          </p>
        </div>
      ) : state === "loading" ? (
        <div className="recorder-rest">
          {elsewhere && (
            <p className="soft" role="status">
              This notebook's recorder is open in another tab. Carry on there,
              or close that tab to use this one.
            </p>
          )}
        </div>
      ) : state === "idle" ? (
        <div className="recorder-rest">
          <button
            className="listen-button"
            disabled={disabled}
            onClick={() => void start()}
          >
            <span className="listen-orb">
              <Mic size={30} />
            </span>
            {append ? "Listen some more" : "Start listening"}
          </button>
          <p className="recorder-hint">
            {append
              ? "The new audio is added to the end of this recording."
              : "Uses this computer's microphone. It keeps listening while you use other tabs and apps."}{" "}
            Only record where you're allowed to.
          </p>
          <MicOption />
          {onCancel && (
            <button className="link" onClick={onCancel}>
              Not now
            </button>
          )}
        </div>
      ) : state === "requesting" || state === "starting" ? (
        <div className="recorder-rest">
          <LoaderCircle className="spin" size={26} />
          <p className="recorder-hint">
            {state === "requesting"
              ? "Allow the microphone when your browser asks."
              : "Starting…"}
          </p>
          {state === "requesting" && (
            <button
              className="link"
              onClick={() => {
                requestVersion.current++;
                transition("idle");
              }}
            >
              Cancel
            </button>
          )}
        </div>
      ) : state === "saving" || state === "stopping" ? (
        <div className="recorder-rest" role="status">
          <LoaderCircle className="spin" size={26} />
          <p className="recorder-clock small">{clock(elapsed)}</p>
          <p className="recorder-hint">
            {recovered
              ? "Found audio from before this page closed. Saving it to your notebook…"
              : "Saving your recording to this notebook…"}
          </p>
        </div>
      ) : state === "failed" ? (
        <div className="recorder-rest">
          <p className="recorder-clock small">{clock(elapsed)}</p>
          <div className="button-row">
            {!refused && (
              <button className="primary" onClick={() => void upload()}>
                Try again now
              </button>
            )}
            {url && (
              <a className="button" href={url} download={recordingFile().name}>
                <Download size={16} />
                Download a copy
              </a>
            )}
            <button
              className="button danger-text"
              onClick={() => void discard()}
            >
              <Trash2 size={15} />
              Discard
            </button>
          </div>
        </div>
      ) : (
        // While it records, the page is a plain notepad. The only sign of the
        // recording is one small button that opens the controls.
        <div className="notepad">
          <header className="notepad-bar">
            <span className="notepad-name">TalkWeave</span>
            <div className="rec">
              <button
                className="rec-button"
                aria-haspopup="true"
                aria-expanded={menu}
                title="Recording controls"
                onClick={() => setMenu((open) => !open)}
              >
                <span className={"rec-dot" + (live ? " on" : "")} />
                {live ? "Recording" : "Paused"}
              </button>
              {menu && (
                <div
                  className="rec-menu"
                  role="group"
                  aria-label="Recording controls"
                >
                  <div className="rec-readout">
                    <span className="rec-clock" aria-label="Time recorded">
                      {clock(elapsed)}
                    </span>
                    <div
                      className="meter"
                      role="meter"
                      aria-label="Microphone level"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(level * 100)}
                    >
                      {Array.from({ length: 14 }, (_, i) => {
                        // Mirror outwards from the middle, like a quiet waveform.
                        const distance = Math.abs(i - 6.5) / 7;
                        return (
                          <i
                            key={i}
                            style={{
                              height: `${12 + Math.max(0, level * 1.25 - distance) * 88}%`,
                            }}
                          />
                        );
                      })}
                    </div>
                  </div>
                  <button
                    className="button small"
                    onClick={() => {
                      if (recorder.current?.state === "recording")
                        recorder.current.pause();
                      else if (recorder.current?.state === "paused")
                        recorder.current.resume();
                    }}
                  >
                    {live ? <Pause size={14} /> : <Play size={14} />}
                    {live ? "Pause" : "Resume"}
                  </button>
                  <button
                    className="button small"
                    disabled={!live}
                    onClick={flag}
                    title="Mark this moment as important without typing anything"
                  >
                    <Flag size={14} />
                    Flag this moment
                    {flagged > 0 && <span className="count">{flagged}</span>}
                  </button>
                  <button
                    className="button small"
                    onClick={() => {
                      setMenu(false);
                      setDim(true);
                    }}
                  >
                    <Moon size={14} />
                    Dim the screen
                  </button>
                  <button className="primary small" onClick={() => stop()}>
                    <Square size={12} />
                    Finish
                  </button>
                  <p className="rec-hint">
                    Saved on this computer as it goes. Other tabs and apps are
                    fine; keep this window open and the laptop awake.
                  </p>
                </div>
              )}
            </div>
          </header>
          {alert}
          <div className="notepad-page">
            <h1>{title}</h1>
            <textarea
              ref={pad}
              autoFocus
              aria-label="Your notes"
              placeholder="Jot things down as you go. Each line remembers when you wrote it."
              spellCheck
              value={text}
              onChange={(e) => write(e.target.value)}
            />
            {canAsk && (
              // Easy to miss on purpose. Nothing is sent until a button
              // inside the opened strip is pressed.
              <div className="ask">
                {!askOpen ? (
                  <button className="ask-open" onClick={() => setAskOpen(true)}>
                    Ask a question
                  </button>
                ) : (
                  <div className="ask-strip" role="group" aria-label="Ask">
                    {!askTold && (
                      <p className="ask-note">
                        Asking sends the recent part of this recording to OpenAI
                        to be transcribed, now rather than when you weave.
                        Nothing is sent until you press a button here. Typing is
                        picked up by the microphone, so keep it short.
                      </p>
                    )}
                    <form
                      className="ask-row"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void ask("ask");
                      }}
                    >
                      <input
                        autoFocus
                        aria-label="Your question about the talk"
                        placeholder="What did they mean by…"
                        maxLength={ASK_LIMITS.question}
                        value={question}
                        disabled={!!asking}
                        onChange={(e) => setQuestion(e.target.value)}
                      />
                      <button
                        className="button small"
                        disabled={!!asking || !question.trim()}
                      >
                        Ask
                      </button>
                    </form>
                    <div className="ask-tools">
                      <button
                        className="link"
                        disabled={!!asking}
                        onClick={() => void ask("suggest")}
                      >
                        Suggest questions for the speaker
                      </button>
                      <label>
                        from{" "}
                        <select
                          aria-label="How much of the talk to send"
                          value={span}
                          disabled={!!asking}
                          onChange={(e) => setSpan(Number(e.target.value))}
                        >
                          {SPANS.map(([, label], i) => (
                            <option key={label} value={i}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button className="link" onClick={closeAsk}>
                        Close
                      </button>
                    </div>
                    {asking && (
                      <p className="ask-note" role="status">
                        <LoaderCircle className="spin" size={13} /> {asking}
                      </p>
                    )}
                    {askError && (
                      <p className="ask-note" role="alert">
                        {askError}
                      </p>
                    )}
                    {reply && (
                      <div className="ask-reply" aria-live="polite">
                        {reply.kind === "suggest" ? (
                          <ul>
                            {reply.lines.map((line, i) => (
                              <li key={i}>{line}</li>
                            ))}
                          </ul>
                        ) : (
                          <p>{reply.lines.join(" ")}</p>
                        )}
                        <p className="ask-note">
                          From a rough machine transcript of {clock(reply.from)}
                          –{clock(reply.to)}. Names and numbers may be misheard;
                          the recording is what counts.{" "}
                          <button
                            className="link"
                            disabled={kept}
                            onClick={keep}
                          >
                            {kept ? "Added to your notes" : "Add to my notes"}
                          </button>
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
      {!active && alert}
      {dim && active && (
        <button
          className="dim-screen"
          onClick={leaveDim}
          aria-label="Leave dimmed screen"
        >
          <span className={"rec-dot" + (live ? " on" : "")} />
          <span className="dim-hint">Click anywhere to come back</span>
        </button>
      )}
    </section>
  );
}
