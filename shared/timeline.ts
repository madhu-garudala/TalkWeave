// Pure timeline maths shared by the server (which decides) and the UI (which
// explains). Wall-clock time and audio time are different things: pauses and
// interruptions leave gaps in the wall clock that do not exist in the audio.
import type { Photo, Placement, RecordingSegment, Session } from "./types.js";

/** A photo this close to either end of the recording still belongs to it. */
export const EDGE_TOLERANCE_SECONDS = 20;

/** The photo's capture instant in epoch ms, or null if it cannot be known. */
export function captureInstant(
  photo: Pick<Photo, "captureTime" | "captureOffset">,
  fallbackOffset: string,
): number | null {
  if (!photo.captureTime) return null;
  const offset = photo.captureOffset || fallbackOffset;
  if (!/^(Z|[+-]\d{2}:\d{2})$/.test(offset)) return null;
  const value = Date.parse(photo.captureTime + offset);
  return Number.isFinite(value) ? value : null;
}

/** Where in the audio a wall-clock instant falls. */
export function mediaAt(
  segments: RecordingSegment[],
  instant: number,
): Pick<Placement, "at" | "reason"> {
  if (!segments.length) return { at: null, reason: "no-start" };
  const tolerance = EDGE_TOLERANCE_SECONDS * 1000;
  const first = segments[0];
  const last = segments[segments.length - 1];
  if (instant < Date.parse(first.wallStart))
    return Date.parse(first.wallStart) - instant <= tolerance
      ? { at: first.mediaStart, reason: "" }
      : { at: null, reason: "before" };
  if (instant > Date.parse(last.wallEnd))
    return instant - Date.parse(last.wallEnd) <= tolerance
      ? { at: last.mediaEnd, reason: "" }
      : { at: null, reason: "after" };
  for (const [i, segment] of segments.entries()) {
    const start = Date.parse(segment.wallStart);
    const end = Date.parse(segment.wallEnd);
    if (instant >= start && instant <= end)
      return {
        // The stopwatch and the decoded audio rarely agree to the second, so
        // go by how far through the stretch the instant is, not by seconds.
        at:
          end > start
            ? segment.mediaStart +
              ((instant - start) / (end - start)) *
                (segment.mediaEnd - segment.mediaStart)
            : segment.mediaStart,
        reason: "",
      };
    // Taken while capture was paused: nothing was recorded at that instant,
    // but the photo still belongs between what came before and after.
    const next = segments[i + 1];
    if (next && instant > end && instant < Date.parse(next.wallStart))
      return { at: segment.mediaEnd, reason: "gap" };
  }
  return { at: null, reason: "after" };
}

/** The wall-clock instant (epoch ms) of a position in the audio. */
export function wallAt(
  segments: RecordingSegment[],
  media: number,
): number | null {
  for (const segment of segments)
    if (media >= segment.mediaStart && media <= segment.mediaEnd) {
      const start = Date.parse(segment.wallStart);
      const length = segment.mediaEnd - segment.mediaStart;
      return length > 0
        ? start +
            ((media - segment.mediaStart) / length) *
              (Date.parse(segment.wallEnd) - start)
        : start;
    }
  return null;
}

type Timing = Pick<
  Session,
  "recordingSegments" | "photoTimezone" | "deviceOffset"
>;

export function placePhoto(session: Timing, photo: Photo): Placement {
  // Placed by hand, or cut from the video at a known second: not the clock's to move.
  if (photo.placement.source === "manual" || photo.placement.source === "frame")
    return photo.placement;
  const instant = captureInstant(photo, session.photoTimezone);
  if (instant === null)
    return photo.placement.source === "content"
      ? photo.placement
      : { at: null, source: "none", reason: "no-time" };
  const mapped = mediaAt(
    session.recordingSegments,
    instant + session.deviceOffset * 1000,
  );
  if (mapped.at === null)
    return photo.placement.source === "content" && mapped.reason === "no-start"
      ? photo.placement
      : { at: null, source: "none", reason: mapped.reason };
  return { at: mapped.at, source: "clock", reason: mapped.reason };
}

export function placePhotos(session: Timing & Pick<Session, "photos">) {
  for (const photo of session.photos)
    photo.placement = placePhoto(session, photo);
}

/** Photos in the order they belong on the timeline; unplaced ones last. */
export function byTimeline(photos: Photo[]) {
  // Taken before the recording, then during it in order, then after it,
  // then the ones with no usable time at all.
  const key = ({ placement }: Photo) =>
    placement.at ??
    (placement.reason === "before"
      ? -1
      : placement.reason === "after"
        ? Number.MAX_VALUE
        : Infinity);
  return [...photos].sort(
    (a, b) =>
      (key(a) === key(b) ? 0 : key(a) < key(b) ? -1 : 1) ||
      (a.captureTime || "").localeCompare(b.captureTime || ""),
  );
}

export function validateSegments(
  segments: RecordingSegment[],
  duration: number,
) {
  let lastWall = -Infinity;
  let lastMedia = 0;
  for (const s of segments) {
    const start = Date.parse(s.wallStart);
    const end = Date.parse(s.wallEnd);
    const length = s.mediaEnd - s.mediaStart;
    if (
      ![start, end, s.mediaStart, s.mediaEnd].every(Number.isFinite) ||
      start < lastWall ||
      end <= start ||
      s.mediaStart < lastMedia - 0.001 ||
      length <= 0 ||
      s.mediaEnd > duration + 0.5 ||
      Math.abs((end - start) / 1000 - length) > Math.max(2, length * 0.01)
    )
      throw new Error(
        "Recording intervals must be in order, inside the audio, and as long on the clock as in the audio.",
      );
    lastWall = end;
    lastMedia = s.mediaEnd;
  }
}

/**
 * Reconcile the browser's stopwatch with the audio that was actually decoded.
 * A small difference is clock drift and is spread evenly. A large one means
 * audio was lost or gained at the end (a crash, a late flush), so only the
 * tail is adjusted and the result is reported as approximate.
 */
export function fitIntervals(
  intervals: RecordingSegment[],
  startedAt: string,
  decoded: number,
): { segments: RecordingSegment[]; exact: boolean; scale: number } {
  const real = intervals.filter((i) => i.mediaEnd - i.mediaStart > 0.01);
  const measured = real.at(-1)?.mediaEnd ?? 0;
  const whole = (exact: boolean) => ({
    segments: [
      {
        wallStart: startedAt,
        wallEnd: new Date(Date.parse(startedAt) + decoded * 1000).toISOString(),
        mediaStart: 0,
        mediaEnd: decoded,
      },
    ],
    exact,
    scale: 1,
  });
  if (!real.length) return whole(false);
  const result = (
    segments: RecordingSegment[],
    exact: boolean,
    scale: number,
  ) => {
    try {
      validateSegments(segments, decoded);
      return { segments, exact, scale };
    } catch {
      return whole(false);
    }
  };
  if (Math.abs(measured - decoded) <= Math.max(2, decoded * 0.005)) {
    const scale = decoded / measured;
    return result(
      real.map((i) => ({
        ...i,
        mediaStart: i.mediaStart * scale,
        mediaEnd: i.mediaEnd * scale,
      })),
      true,
      scale,
    );
  }
  const kept = real
    .filter((i) => i.mediaStart < decoded - 0.01)
    .map((i) => ({ ...i }));
  const tail = kept.at(-1);
  if (!tail) return whole(false);
  tail.wallEnd = new Date(
    Date.parse(tail.wallStart) + (decoded - tail.mediaStart) * 1000,
  ).toISOString();
  tail.mediaEnd = decoded;
  return result(kept, false, 1);
}

/** UTC offset of the given zone-less local time in this runtime's zone. */
export function localOffset(date = new Date()) {
  const minutes = -date.getTimezoneOffset();
  const abs = Math.abs(minutes);
  return (
    (minutes < 0 ? "-" : "+") +
    String(Math.floor(abs / 60)).padStart(2, "0") +
    ":" +
    String(abs % 60).padStart(2, "0")
  );
}
