import { useEffect } from "react";
import {
  ChevronLeft,
  ChevronRight,
  MapPin,
  Pause,
  Play,
  RotateCcw,
  Trash2,
} from "lucide-react";
import type { Session } from "../shared/types";
import { clock } from "../shared/types";
import { byTimeline } from "../shared/timeline";
import { mediaUrl } from "./api";
import { Modal, placementStory } from "./ui";
import { Timeline } from "./Timeline";
import { type Player, usePlayerState } from "./usePlayer";
import type { Actions } from "./SessionView";

export function PhotoViewer({
  s,
  photoId,
  player,
  actions,
  show,
  close,
}: {
  s: Session;
  photoId: string;
  player: Player;
  actions: Actions;
  show: (id: string) => void;
  close: () => void;
}) {
  const ordered = byTimeline(s.photos);
  const index = ordered.findIndex((p) => p.id === photoId);
  const photo = ordered[index];
  const { time, playing } = usePlayerState(player);
  useEffect(() => {
    if (!photo) close();
  }, [photo, close]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest("input, textarea")) return;
      if (e.key === "ArrowLeft" && ordered[index - 1])
        show(ordered[index - 1].id);
      if (e.key === "ArrowRight" && ordered[index + 1])
        show(ordered[index + 1].id);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  if (!photo) return null;
  const at = photo.placement.at;
  const patch = (label: string, body: unknown) =>
    actions.update(
      label,
      `/sessions/${s.id}/photos/${photo.id}`,
      "PATCH",
      body,
    );
  // Only worth offering once the listener has moved the playhead somewhere
  // other than where the photo already sits.
  const elsewhere = !!s.audio && (at === null || Math.abs(time - at) > 1.5);
  return (
    <Modal
      title={photo.analysis?.title || photo.name}
      close={close}
      className="viewer"
    >
      <div className="viewer-grid">
        <div className="viewer-image">
          <a
            href={mediaUrl(s, photo.original)}
            target="_blank"
            rel="noreferrer"
            title="Open the original file"
          >
            <img
              src={mediaUrl(s, photo.display)}
              alt={photo.analysis?.description || photo.name}
            />
          </a>
          <div className="viewer-nav">
            <button
              className="icon"
              disabled={!ordered[index - 1]}
              onClick={() => show(ordered[index - 1].id)}
              aria-label="Previous photo"
            >
              <ChevronLeft size={20} />
            </button>
            <span>
              {index + 1} of {ordered.length}
            </span>
            <button
              className="icon"
              disabled={!ordered[index + 1]}
              onClick={() => show(ordered[index + 1].id)}
              aria-label="Next photo"
            >
              <ChevronRight size={20} />
            </button>
          </div>
        </div>
        <div className="viewer-side">
          <p className="story">{placementStory(s, photo)}</p>
          {s.audio && (
            <div className="viewer-player">
              <button
                className="play"
                onClick={player.toggle}
                aria-label={playing ? "Pause" : "Play the recording"}
              >
                {playing ? <Pause size={16} /> : <Play size={16} />}
              </button>
              <Timeline s={s} player={player} size="compact" />
              <span className="mono">{clock(time)}</span>
            </div>
          )}
          {s.audio && (at !== null || photo.placement.source === "manual") && (
            <div className="button-row">
              {at !== null && (
                <button
                  className="button small"
                  onClick={() => player.playFrom(Math.max(0, at - 8))}
                >
                  <Play size={14} />
                  Hear what was being said
                </button>
              )}
              {photo.placement.source === "manual" && s.mode !== "fixture" && (
                <button
                  className="button small"
                  disabled={actions.locked}
                  onClick={() => void patch("Resetting", { reset: true })}
                >
                  <RotateCcw size={14} />
                  Back to camera time
                </button>
              )}
            </div>
          )}
          {s.audio && s.mode !== "fixture" && (
            <div className="fix">
              <h3>In the wrong spot?</h3>
              <p>
                Play or drag the line above to the moment this slide is being
                discussed, then choose what to move.
              </p>
              <div className="button-row">
                <button
                  className="button small"
                  disabled={actions.locked || !elsewhere}
                  onClick={() => void patch("Moving photo", { at: time })}
                >
                  <MapPin size={14} />
                  Put this photo at {clock(time)}
                </button>
                {photo.captureTime && (
                  <button
                    className="button small"
                    disabled={actions.locked || !elsewhere}
                    onClick={() =>
                      void patch("Shifting photos", {
                        at: time,
                        shiftAll: true,
                      })
                    }
                    title="Use this photo to correct the clock for every photo"
                  >
                    Shift all photos to match
                  </button>
                )}
              </div>
            </div>
          )}
          {photo.analysis && (
            <>
              {photo.analysis.description && (
                <p className="soft">{photo.analysis.description}</p>
              )}
              {photo.analysis.text && (
                <details>
                  <summary>Text on the slide</summary>
                  <pre>{photo.analysis.text}</pre>
                </details>
              )}
              {photo.analysis.unreadable.map((note, i) => (
                <p className="soft small" key={i}>
                  Couldn't read: {note}
                </p>
              ))}
            </>
          )}
          <p className="soft small">{photo.name}</p>
          {s.mode !== "fixture" && (
            <button
              className="link danger-text"
              disabled={actions.locked}
              onClick={() => {
                if (!window.confirm("Remove this photo from the notebook?"))
                  return;
                const next = ordered[index + 1] || ordered[index - 1];
                void actions
                  .update(
                    "Removing photo",
                    `/sessions/${s.id}/photos/${photo.id}`,
                    "DELETE",
                  )
                  .then((ok) => {
                    if (!ok) return;
                    if (next) show(next.id);
                    else close();
                  });
              }}
            >
              <Trash2 size={14} />
              Remove this photo
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
