import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Flag, PenLine } from "lucide-react";
import type { Session } from "../shared/types";
import { clock } from "../shared/types";
import { mediaUrl } from "./api";
import { type Player, usePlayerState } from "./usePlayer";

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(entry.contentRect.width),
    );
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/** A tick spacing that gives roughly six labels across the recording. */
function tickStep(duration: number) {
  const steps = [10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
  return steps.find((step) => duration / step <= 7) ?? 3600;
}

const Wave = memo(function Wave({ peaks }: { peaks: number[] }) {
  const path = useMemo(() => {
    const values = peaks.length ? peaks : [0, 0];
    return values
      .map((v, i) => {
        const half = Math.max(1.5, v * 0.46);
        return `M${i + 0.5} ${50 - half}V${50 + half}`;
      })
      .join("");
  }, [peaks]);
  return (
    <svg
      viewBox={`0 0 ${Math.max(2, peaks.length)} 100`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path d={path} />
    </svg>
  );
});

function Progress({
  player,
  duration,
  peaks,
}: {
  player: Player;
  duration: number;
  peaks: number[];
}) {
  const { time } = usePlayerState(player);
  const done = Math.min(100, (time / duration) * 100);
  return (
    <>
      <div
        className="wave played"
        style={{ clipPath: `inset(0 ${100 - done}% 0 0)` }}
      >
        <Wave peaks={peaks} />
      </div>
      <i className="playhead" style={{ left: `${done}%` }} />
    </>
  );
}

/**
 * The recording drawn as one line of time, with every photo pinned where it
 * was taken. This is the picture of what weaving works from.
 */
export function Timeline({
  s,
  player,
  size,
  onPhoto,
}: {
  s: Session;
  player: Player;
  size: "large" | "compact";
  onPhoto?: (id: string) => void;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const duration = s.audio?.duration || 1;
  const large = size === "large";
  const pins = useMemo(() => {
    const placed = s.photos
      .filter((p) => p.placement.at !== null)
      .sort((a, b) => a.placement.at! - b.placement.at!);
    // Thumbnails that would overlap drop to the next row.
    const thumb = 50;
    const rowEnds: number[] = [];
    return placed.map((photo) => {
      const x = (photo.placement.at! / duration) * width;
      let row = rowEnds.findIndex((end) => x - thumb / 2 >= end);
      if (row === -1)
        row =
          rowEnds.length < 3
            ? rowEnds.length
            : rowEnds.indexOf(Math.min(...rowEnds));
      rowEnds[row] = x + thumb / 2 + 2;
      return { photo, row };
    });
  }, [s.photos, duration, width]);
  const rows = large ? Math.max(1, ...pins.map((p) => p.row + 1)) : 0;
  const pauses = s.recordingSegments.slice(0, -1).map((segment, i) => ({
    at: segment.mediaEnd,
    seconds:
      (Date.parse(s.recordingSegments[i + 1].wallStart) -
        Date.parse(segment.wallEnd)) /
      1000,
  }));
  const talks = s.notes?.talks || [];
  const step = tickStep(duration);
  const seekFrom = (e: React.PointerEvent<HTMLDivElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return (
      Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)) * duration
    );
  };
  return (
    <div className={`timeline ${size}`} ref={ref}>
      {large && pins.length > 0 && (
        <div className="pin-rows" style={{ height: rows * 44 + 6 }}>
          {pins.map(({ photo, row }, i) => (
            <button
              key={photo.id}
              className={"pin " + photo.placement.source}
              style={{
                left: `${(photo.placement.at! / duration) * 100}%`,
                bottom: row * 44,
              }}
              onClick={() => onPhoto?.(photo.id)}
              aria-label={`Photo ${i + 1}, at ${clock(photo.placement.at!)}`}
              title={`${photo.analysis?.title || photo.name} · ${clock(photo.placement.at!)}`}
            >
              <img src={mediaUrl(s, photo.display)} alt="" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      <div
        className="track"
        role="slider"
        tabIndex={0}
        aria-label="Position in the recording"
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(player.time())}
        aria-valuetext={clock(player.time())}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          player.seek(seekFrom(e));
        }}
        onPointerMove={(e) => {
          if (e.buttons === 1) player.seek(seekFrom(e));
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight")
            player.seek(Math.min(duration, player.time() + 5));
          if (e.key === "ArrowLeft")
            player.seek(Math.max(0, player.time() - 5));
          if (e.key === "Home") player.seek(0);
          if (e.key === "End") player.seek(duration);
        }}
      >
        {talks.map(
          (talk, i) =>
            talk.kind === "talk" && (
              <i
                key={talk.id}
                className={"band" + (i % 2 ? " alt" : "")}
                style={{
                  left: `${(talk.start / duration) * 100}%`,
                  width: `${((talk.end - talk.start) / duration) * 100}%`,
                }}
              />
            ),
        )}
        <div className="wave">
          <Wave peaks={s.audio?.peaks || []} />
        </div>
        <Progress
          player={player}
          duration={duration}
          peaks={s.audio?.peaks || []}
        />
        {pauses.map((pause) => (
          <i
            key={pause.at}
            className="pause-mark"
            style={{ left: `${(pause.at / duration) * 100}%` }}
            title={`Paused for ${Math.max(1, Math.round(pause.seconds / 60))} min here`}
          />
        ))}
        {pins.map(({ photo }) => (
          <i
            key={photo.id}
            className={"stem " + photo.placement.source}
            style={{ left: `${(photo.placement.at! / duration) * 100}%` }}
          />
        ))}
        {s.marks.map((mark) => (
          <span
            key={mark}
            className="flag-mark"
            style={{ left: `${(mark / duration) * 100}%` }}
            title={`You flagged ${clock(mark)}`}
          >
            <Flag size={11} />
          </span>
        ))}
        {s.typed.map((note, i) => (
          <span
            key={"typed-" + i}
            className="flag-mark typed"
            style={{ left: `${(note.at / duration) * 100}%` }}
            title={`You wrote at ${clock(note.at)}: ${note.text}`}
          >
            <PenLine size={11} />
          </span>
        ))}
      </div>
      {large && (
        <div className="ticks" aria-hidden="true">
          {Array.from(
            { length: Math.floor(duration / step) + 1 },
            (_, i) => i * step,
          )
            .filter((t) => t === 0 || (t / duration) * width < width - 34)
            .map((t) => (
              <span key={t} style={{ left: `${(t / duration) * 100}%` }}>
                {clock(t)}
              </span>
            ))}
          <span className="end">{clock(duration)}</span>
        </div>
      )}
    </div>
  );
}
