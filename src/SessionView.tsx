import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Download,
  FileText,
  LoaderCircle,
  Package,
  Pause,
  Play,
  ScrollText,
  Trash2,
} from "lucide-react";
import type { Config, Session } from "../shared/types";
import { clock } from "../shared/types";
import { api, mediaUrl } from "./api";
import { BriefView } from "./Brief";
import { Notebook } from "./Notebook";
import { PhotoViewer } from "./PhotoViewer";
import { Sources } from "./Sources";
import { Timeline } from "./Timeline";
import { Transcript } from "./Transcript";
import { draftSessionIds } from "./recording-store";
import { type Player, usePlayer, usePlayerState } from "./usePlayer";

export type Actions = {
  /** True while the notebook can't be changed: weaving, or a save in flight. */
  locked: boolean;
  /** Send one change; the server answers with the updated notebook. */
  update: (
    label: string,
    url: string,
    method?: string,
    body?: unknown,
    quiet?: boolean,
  ) => Promise<boolean>;
  /** Several requests under one "busy" label. */
  run: (label: string, work: () => Promise<void>) => Promise<boolean>;
  apply: (s: Session) => void;
};

const RATES = [1, 1.25, 1.5, 2];

function Dock({
  s,
  player,
  transcriptOpen,
  toggleTranscript,
}: {
  s: Session;
  player: Player;
  transcriptOpen: boolean;
  toggleTranscript: () => void;
}) {
  const { time, playing, rate } = usePlayerState(player);
  const talk = s.notes?.talks.find((t) => time >= t.start && time < t.end);
  return (
    <div className="dock" role="region" aria-label="Recording player">
      <button
        className="play"
        onClick={player.toggle}
        aria-label={playing ? "Pause" : "Play the recording"}
      >
        {playing ? <Pause size={18} /> : <Play size={18} />}
      </button>
      <div className="dock-time">
        <span className="mono">
          {clock(time)} <i>/ {clock(s.audio!.duration)}</i>
        </span>
        {talk && (
          <small>
            {talk.kind === "talk" ? talk.title : talk.title || "Between talks"}
          </small>
        )}
      </div>
      <Timeline s={s} player={player} size="compact" />
      <button
        className="button small rate"
        onClick={() =>
          player.setRate(RATES[(RATES.indexOf(rate) + 1) % RATES.length])
        }
        aria-label={`Playback speed ${rate}×. Change speed`}
      >
        {rate}×
      </button>
      <button
        className={"button small" + (transcriptOpen ? " on" : "")}
        onClick={toggleTranscript}
        aria-pressed={transcriptOpen}
      >
        <ScrollText size={15} />
        <span className="wide-only">Transcript</span>
      </button>
    </div>
  );
}

function Title({ s, actions }: { s: Session; actions: Actions }) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(s.title);
  useEffect(() => setTitle(s.title), [s.title]);
  if (s.mode === "fixture") return <h1>{s.title}</h1>;
  return editing ? (
    <form
      className="title-form"
      onSubmit={(e) => {
        e.preventDefault();
        setEditing(false);
        if (title.trim() && title.trim() !== s.title)
          void actions.update("Renaming", `/sessions/${s.id}`, "PATCH", {
            title: title.trim(),
          });
        else setTitle(s.title);
      }}
    >
      <input
        aria-label="Notebook name"
        autoFocus
        maxLength={200}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onBlur={(e) => e.currentTarget.form?.requestSubmit()}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setTitle(s.title);
            setEditing(false);
          }
        }}
      />
    </form>
  ) : (
    <h1>
      <button
        className="title-button"
        disabled={actions.locked}
        onClick={() => setEditing(true)}
        title="Rename this notebook"
      >
        {s.title}
      </button>
    </h1>
  );
}

export function SessionView({
  id,
  config,
  autoListen,
  toast,
  home,
}: {
  id: string;
  config: Config;
  /** The user pressed "Start listening" on the home page a moment ago. */
  autoListen: boolean;
  toast: (message: string, kind?: "error" | "info") => void;
  home: () => void;
}) {
  const [s, setS] = useState<Session | null>(null);
  const [missing, setMissing] = useState("");
  const [busy, setBusy] = useState("");
  const [view, setView] = useState<"notes" | "sources" | null>(null);
  const [recording, setRecording] = useState(false);
  const [hasDraft, setHasDraft] = useState<boolean | null>(null);
  const [photoId, setPhotoId] = useState("");
  const [transcript, setTranscript] = useState(false);
  const [exporting, setExporting] = useState(false);
  const latest = useRef<Session | null>(null);
  const player = usePlayer((message) => toast(message));

  // A slow poll must never overwrite a newer answer from a save.
  const apply = useCallback((next: Session) => {
    if (
      latest.current &&
      latest.current.id === next.id &&
      next.revision < latest.current.revision
    )
      return;
    latest.current = next;
    setS(next);
  }, []);

  useEffect(() => {
    let live = true;
    latest.current = null;
    setS(null);
    setMissing("");
    void Promise.all([
      api<Session>(`/sessions/${id}`),
      draftSessionIds()
        .then((ids) => ids.includes(id))
        .catch(() => false),
    ])
      .then(([session, draft]) => {
        if (!live) return;
        apply(session);
        setHasDraft(draft);
        setView(
          session.notes &&
            !draft &&
            !autoListen &&
            session.job.status !== "running"
            ? "notes"
            : "sources",
        );
      })
      .catch(
        (e) =>
          live &&
          setMissing(
            e instanceof Error
              ? e.message
              : "This notebook couldn't be opened.",
          ),
      );
    return () => {
      live = false;
    };
    // autoListen only matters for the first render of a notebook.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, apply]);

  const running = s?.job.status === "running";
  useEffect(() => {
    if (!running) return;
    let live = true;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await api<Session>(`/sessions/${id}`);
        if (!live) return;
        apply(next);
        if (next.job.status !== "running") {
          if (next.job.status === "completed") {
            setView("notes");
            window.scrollTo({ top: 0 });
          }
          return;
        }
      } catch {
        /* The server may be restarting; keep asking. */
      }
      if (live) timer = window.setTimeout(poll, 1000);
    };
    timer = window.setTimeout(poll, 700);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [running, id, apply]);

  useEffect(() => {
    if (s) document.title = `${s.title} · TalkWeave`;
    return () => {
      document.title = "TalkWeave";
    };
  }, [s?.title]);

  const locked = !!busy || running || recording;
  const actions: Actions = useMemo(() => {
    const run: Actions["run"] = async (label, work) => {
      setBusy(label);
      try {
        await work();
        return true;
      } catch (e) {
        toast(e instanceof Error ? e.message : "Something went wrong.");
        return false;
      } finally {
        setBusy("");
      }
    };
    return {
      locked,
      apply,
      run,
      update: (label, url, method = "POST", body, quiet = false) => {
        const work = async () => apply(await api<Session>(url, method, body));
        if (!quiet) return run(label, work);
        return work().then(
          () => true,
          (e) => {
            toast(e instanceof Error ? e.message : "Something went wrong.");
            return false;
          },
        );
      },
    };
  }, [locked, apply, toast]);

  const openPhoto = useCallback((photo: string) => setPhotoId(photo), []);
  const closePhoto = useCallback(() => setPhotoId(""), []);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement;
      if (
        e.key !== " " ||
        target.closest(
          "input, textarea, select, button, a, [role=slider], dialog",
        )
      )
        return;
      if (!latest.current?.audio || recording) return;
      e.preventDefault();
      player.toggle();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [player, recording]);

  if (missing)
    return (
      <main className="page narrow">
        <div className="empty">
          <h1>This notebook isn't here</h1>
          <p>{missing}</p>
          <button className="primary" onClick={home}>
            Back to your notebooks
          </button>
        </div>
      </main>
    );
  if (!s || !view || hasDraft === null)
    return (
      <main className="page narrow">
        <p className="soft loading" role="status">
          <LoaderCircle className="spin" size={18} /> Opening notebook…
        </p>
      </main>
    );

  const leave = () => {
    if (recording)
      return toast(
        "TalkWeave is still listening. Finish the recording before leaving this notebook.",
        "info",
      );
    home();
  };
  const showNotes = view === "notes" && !!s.notes;
  return (
    <div
      className={
        "session" +
        (s.audio ? " has-dock" : "") +
        (transcript ? " with-transcript" : "")
      }
    >
      <header className="session-head">
        <button className="link back" onClick={leave}>
          <ArrowLeft size={15} />
          Notebooks
        </button>
        <div className="session-title">
          <Title s={s} actions={actions} />
          {busy && (
            <span className="soft small busy" role="status">
              <LoaderCircle className="spin" size={13} /> {busy}…
            </span>
          )}
        </div>
        <div className="session-tools">
          {s.notes && (
            <div className="tabs" role="tablist" aria-label="Notebook views">
              <button
                role="tab"
                aria-selected={showNotes}
                disabled={recording}
                onClick={() => setView("notes")}
              >
                Notes
              </button>
              <button
                role="tab"
                aria-selected={!showNotes}
                onClick={() => setView("sources")}
              >
                Recording &amp; photos
              </button>
            </div>
          )}
          {s.notes && (
            <div className="menu-wrap">
              <button
                className="button small"
                aria-label="Export"
                aria-haspopup="menu"
                aria-expanded={exporting}
                onClick={() => setExporting((v) => !v)}
              >
                <Download size={15} />
                <span className="not-narrow">Export</span>
              </button>
              {exporting && (
                <>
                  <div
                    className="menu-shade"
                    onClick={() => setExporting(false)}
                  />
                  <div className="menu" role="menu">
                    <a
                      role="menuitem"
                      href={`/api/sessions/${s.id}/export.html`}
                      download
                      onClick={() => setExporting(false)}
                    >
                      <FileText size={16} />
                      <span>
                        <strong>One web page</strong>
                        <small>
                          Notes, photos and transcript in a single file that
                          opens anywhere
                        </small>
                      </span>
                    </a>
                    <a
                      role="menuitem"
                      href={`/api/sessions/${s.id}/bundle.zip`}
                      download
                      onClick={() => setExporting(false)}
                    >
                      <Package size={16} />
                      <span>
                        <strong>Web page with the recording</strong>
                        <small>A zip with the same page plus the audio</small>
                      </span>
                    </a>
                  </div>
                </>
              )}
            </div>
          )}
          <button
            className="icon"
            aria-label="Delete this notebook"
            title="Delete this notebook"
            disabled={recording || !!busy}
            onClick={() => {
              if (
                !window.confirm(
                  `Delete “${s.title}” with its recording, photos and notes? This can't be undone.`,
                )
              )
                return;
              void (async () => {
                setBusy("Deleting");
                try {
                  await api(`/sessions/${s.id}`, "DELETE");
                  home();
                } catch (e) {
                  toast(
                    e instanceof Error
                      ? e.message
                      : "Couldn't delete this notebook.",
                  );
                  setBusy("");
                }
              })();
            }}
          >
            <Trash2 size={16} />
          </button>
        </div>
      </header>

      <main className="session-main">
        {s.brief ? (
          <BriefView s={s} config={config} actions={actions} />
        ) : showNotes ? (
          <Notebook
            s={s}
            player={player}
            actions={actions}
            onPhoto={openPhoto}
            openSources={() => setView("sources")}
            openTranscript={() => setTranscript(true)}
          />
        ) : (
          <Sources
            s={s}
            config={config}
            player={player}
            actions={actions}
            autoListen={autoListen && !s.audio}
            hasDraft={hasDraft}
            recording={recording}
            setRecording={setRecording}
            onSettled={() => setHasDraft(false)}
            onPhoto={openPhoto}
            openNotes={() => {
              setView("notes");
              window.scrollTo({ top: 0 });
            }}
          />
        )}
      </main>

      {transcript && (
        <Transcript
          s={s}
          player={player}
          actions={actions}
          onPhoto={openPhoto}
          close={() => setTranscript(false)}
        />
      )}

      {s.audio && (
        <>
          <audio
            ref={player.attach}
            src={mediaUrl(s, s.audio.playback)}
            preload="metadata"
          />
          {!recording && (
            <Dock
              s={s}
              player={player}
              transcriptOpen={transcript}
              toggleTranscript={() => setTranscript((v) => !v)}
            />
          )}
        </>
      )}
      {photoId && (
        <PhotoViewer
          s={s}
          photoId={photoId}
          player={player}
          actions={actions}
          show={openPhoto}
          close={closePhoto}
        />
      )}
    </div>
  );
}
