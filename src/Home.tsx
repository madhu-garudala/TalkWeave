import { useEffect, useRef, useState } from "react";
import {
  Camera,
  FileAudio,
  FileText,
  Link2,
  LoaderCircle,
  Mic,
  Sparkles,
} from "lucide-react";
import type { Config, Session, Summary } from "../shared/types";
import { api, browserOffset } from "./api";
import { draftSessionIds } from "./recording-store";
import {
  LinkForm,
  type LinkOptions,
  MicOption,
  dayLabel,
  lengthLabel,
} from "./ui";

const STATE: Record<Summary["state"], string> = {
  empty: "Nothing recorded yet",
  ready: "Ready to weave",
  weaving: "Weaving…",
  woven: "",
  error: "Didn't finish",
};

/** "Tue evening, Nov 10": enough to recognise a notebook before it has a real name. */
function autoTitle() {
  const now = new Date();
  const hour = now.getHours();
  const part = hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening";
  return `${now.toLocaleDateString(undefined, { weekday: "long" })} ${part}, ${now.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

export function Home({
  config,
  open,
  toast,
}: {
  config: Config;
  open: (id: string, listen?: boolean) => void;
  toast: (message: string, kind?: "error" | "info") => void;
}) {
  const [list, setList] = useState<Summary[] | null>(null);
  const [drafts, setDrafts] = useState<string[]>([]);
  const [busy, setBusy] = useState("");
  const [linking, setLinking] = useState(false);
  const [pasting, setPasting] = useState(false);
  const [pasted, setPasted] = useState("");
  const audioInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    let timer = 0;
    const load = async () => {
      try {
        const next = await api<Summary[]>("/sessions");
        if (!live) return;
        setList(next);
        // Keep the "Weaving…" chips honest without a manual reload.
        if (next.some((n) => n.state === "weaving"))
          timer = window.setTimeout(load, 2500);
      } catch (e) {
        if (live) {
          setList((old) => old ?? []);
          toast(
            e instanceof Error ? e.message : "Couldn't load your notebooks.",
          );
        }
      }
    };
    void load();
    void draftSessionIds()
      .then((ids) => live && setDrafts(ids))
      .catch(() => {});
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [toast]);

  const create = () =>
    api<Session>("/sessions", "POST", {
      title: autoTitle(),
      titleAuto: true,
      timezone: browserOffset(),
    });

  async function listen() {
    setBusy("listen");
    try {
      open((await create()).id, true);
    } catch (e) {
      toast(e instanceof Error ? e.message : "Couldn't start a notebook.");
      setBusy("");
    }
  }
  async function bring(file: File | undefined) {
    if (!file) return;
    setBusy("import");
    let created: Session | undefined;
    try {
      created = await create();
      const form = new FormData();
      form.append("audio", file);
      await api<Session>(`/sessions/${created.id}/audio`, "POST", form);
      open(created.id);
    } catch (e) {
      // Don't leave an empty notebook behind for a file that couldn't be read.
      if (created)
        await api(`/sessions/${created.id}`, "DELETE").catch(() => {});
      toast(
        e instanceof Error
          ? e.message
          : "That recording couldn't be brought in.",
      );
      setBusy("");
    }
  }
  async function paste() {
    setBusy("paste");
    let created: Session | undefined;
    try {
      created = await create();
      await api<Session>(`/sessions/${created.id}/brief`, "POST", {
        text: pasted,
      });
      open(created.id);
    } catch (e) {
      if (created)
        await api(`/sessions/${created.id}`, "DELETE").catch(() => {});
      toast(e instanceof Error ? e.message : "That text couldn't be used.");
      setBusy("");
    }
  }
  async function link(url: string, options: LinkOptions) {
    setBusy("link");
    let created: Session | undefined;
    try {
      created = await create();
      await api<Session>(`/sessions/${created.id}/link`, "POST", {
        url,
        ...options,
      });
      open(created.id);
    } catch (e) {
      // Don't leave an empty notebook behind for a link that led nowhere.
      if (created)
        await api(`/sessions/${created.id}`, "DELETE").catch(() => {});
      toast(e instanceof Error ? e.message : "That link couldn't be used.");
      setBusy("");
    }
  }
  async function sample() {
    const existing = list?.find((n) => n.mode === "fixture");
    if (existing) return open(existing.id);
    setBusy("sample");
    try {
      open((await api<Session>("/fixture", "POST")).id);
    } catch (e) {
      toast(e instanceof Error ? e.message : "The sample couldn't be created.");
      setBusy("");
    }
  }

  const waiting = !!busy;
  return (
    <main className="page home">
      <section className="hero">
        <p className="eyebrow">
          For lightning talks, meetups and anything too fast to write down
        </p>
        <h1>
          Listen now.
          <br />
          <em>Weave it together later.</em>
        </h1>
        <p className="lede">
          TalkWeave listens quietly while you watch. Snap the slides with your
          phone as you normally would. Afterwards it lines up each photo with
          what was being said at that moment and writes your notes, talk by
          talk.
        </p>
        <div className="hero-actions">
          <button
            className="primary big"
            disabled={waiting || !config.ffmpeg}
            onClick={() => void listen()}
          >
            {busy === "listen" ? (
              <LoaderCircle className="spin" size={19} />
            ) : (
              <Mic size={19} />
            )}
            Start listening
          </button>
          <button
            className="button big"
            disabled={waiting || !config.ffmpeg}
            onClick={() => audioInput.current?.click()}
          >
            {busy === "import" ? (
              <LoaderCircle className="spin" size={18} />
            ) : (
              <FileAudio size={18} />
            )}
            {busy === "import" ? "Bringing it in…" : "Bring a recording"}
          </button>
          <input
            ref={audioInput}
            type="file"
            hidden
            aria-label="Recording file"
            accept="audio/*,video/mp4,video/quicktime,.m4a,.mp3,.wav,.webm,.ogg,.flac,.aac,.caf"
            onChange={(e) => {
              void bring(e.target.files?.[0]);
              e.target.value = "";
            }}
          />
          <button
            className="button big"
            disabled={waiting || !config.ffmpeg}
            aria-expanded={linking}
            onClick={() => setLinking((open) => !open)}
          >
            <Link2 size={18} />
            From a link
          </button>
        </div>
        {linking && (
          <div className="link-box">
            <LinkForm
              submit={(url, options) => void link(url, options)}
              busy={busy === "link"}
              disabled={waiting || !config.ffmpeg}
              available={config.links}
              label={config.configured ? "Get the notes" : "Bring it in"}
              autoFocus
            />
            <p className="soft small">
              A YouTube video, a podcast episode, a conference recording: any
              page that plays one. Its audio is downloaded to this computer and
              woven into notes like a recording of your own. A page with nothing
              to play, such as an article or a write-up, is read and summarised
              as a short brief instead.{" "}
              <button
                className="link"
                aria-expanded={pasting}
                onClick={() => setPasting((v) => !v)}
              >
                Or paste an article's text
              </button>
            </p>
            {pasting && (
              <form
                className="paste-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void paste();
                }}
              >
                <textarea
                  aria-label="Text of the article"
                  rows={6}
                  placeholder="Paste the text of a page that can't be fetched: one behind a sign-in, say."
                  value={pasted}
                  disabled={waiting}
                  onChange={(e) => setPasted(e.target.value)}
                />
                <button
                  className="button"
                  disabled={waiting || pasted.trim().length < 200}
                >
                  {busy === "paste" && (
                    <LoaderCircle className="spin" size={16} />
                  )}
                  {config.configured ? "Write a brief" : "Save it"}
                </button>
              </form>
            )}
          </div>
        )}
        {!config.ffmpeg && (
          <p className="notice warn">
            FFmpeg isn't installed, so recordings can't be saved yet. Install it
            (for example <code>brew install ffmpeg</code>) and restart
            TalkWeave.
          </p>
        )}
        <ol className="how">
          <li>
            <Mic size={18} />
            <strong>Listen</strong>
            <span>
              Press start and put the laptop down. It keeps recording while you
              use other tabs and apps.
            </span>
          </li>
          <li>
            <Camera size={18} />
            <strong>Snap</strong>
            <span>
              Take photos of slides with your phone's own camera. Nothing to
              install, nothing to hold up.
            </span>
          </li>
          <li>
            <Sparkles size={18} />
            <strong>Weave</strong>
            <span>
              Later, drop the photos in. Their timestamps place them in the
              recording, and the notes get written.
            </span>
          </li>
        </ol>
      </section>

      <section className="shelf" aria-labelledby="shelf-title">
        <div className="shelf-head">
          <h2 id="shelf-title">Your notebooks</h2>
          <button
            className="link"
            disabled={waiting}
            onClick={() => void sample()}
          >
            {busy === "sample" ? "Opening…" : "See a sample notebook"}
          </button>
        </div>
        {list === null ? (
          <p className="soft loading" role="status">
            <LoaderCircle className="spin" size={16} /> Loading…
          </p>
        ) : !list.length ? (
          <p className="soft empty-shelf">
            Nothing here yet. Your first notebook appears as soon as you start
            listening.
          </p>
        ) : (
          <ul className="notebooks">
            {list.map((n) => {
              const draft = drafts.includes(n.id);
              const facts = [
                n.site,
                n.duration ? lengthLabel(n.duration) : "",
                n.talkCount
                  ? `${n.talkCount} talk${n.talkCount === 1 ? "" : "s"}`
                  : "",
                n.photoCount
                  ? `${n.photoCount} photo${n.photoCount === 1 ? "" : "s"}`
                  : "",
              ].filter(Boolean);
              const chip = draft
                ? "Unsaved recording"
                : n.mode === "fixture"
                  ? "Sample"
                  : n.kind === "brief"
                    ? n.state === "woven"
                      ? "Brief"
                      : n.state === "weaving"
                        ? "Writing the brief…"
                        : n.state === "error"
                          ? "Didn't finish"
                          : "Brief not written yet"
                    : STATE[n.state];
              return (
                <li key={n.id}>
                  <a
                    href={`#/s/${n.id}`}
                    onClick={(e) => {
                      e.preventDefault();
                      open(n.id);
                    }}
                  >
                    <div className={"thumbs n" + Math.min(4, n.thumbs.length)}>
                      {n.thumbs.length ? (
                        n.thumbs
                          .slice(0, 4)
                          .map((file) => (
                            <img
                              key={file}
                              src={`/api/sessions/${n.id}/media/${encodeURIComponent(file)}`}
                              alt=""
                              loading="lazy"
                            />
                          ))
                      ) : n.kind === "brief" ? (
                        <FileText size={22} />
                      ) : (
                        <Mic size={22} />
                      )}
                    </div>
                    <div className="notebook-text">
                      <strong>{n.title}</strong>
                      <small>
                        {dayLabel(n.createdAt)}
                        {facts.length > 0 && " · " + facts.join(" · ")}
                      </small>
                      {chip && (
                        <span
                          className={
                            "chip " +
                            (draft
                              ? "error"
                              : n.mode === "fixture"
                                ? "sample"
                                : n.state)
                          }
                        >
                          {chip}
                        </span>
                      )}
                    </div>
                  </a>
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <footer className="home-foot soft small">
        <p>
          Runs on this computer. Recordings, photos and notes stay in the
          TalkWeave folder; only weaving sends audio and photos to OpenAI
          {config.configured ? "" : " (no key is set yet, so weaving is off)"}.
          {config.configured &&
            " While listening, Ask a question sends the recent audio too, and only when you press it."}{" "}
          Record only where you're allowed to.
        </p>
        <MicOption />
      </footer>
    </main>
  );
}
