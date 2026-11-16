import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

/**
 * One audio element for the whole notebook. Position updates go through a
 * tiny store so that only the pieces that draw time re-render while playing.
 */
export type Player = {
  attach: (element: HTMLAudioElement | null) => void;
  subscribe: (listener: () => void) => () => void;
  time: () => number;
  playing: () => boolean;
  /** Jump to a moment and play from it. */
  playFrom: (seconds: number) => void;
  seek: (seconds: number) => void;
  toggle: () => void;
  pause: () => void;
  setRate: (rate: number) => void;
  rate: () => number;
};

export function usePlayer(onError: (message: string) => void): Player {
  const error = useRef(onError);
  error.current = onError;
  return useMemo(() => {
    let element: HTMLAudioElement | null = null;
    let frame = 0;
    let time = 0;
    let playing = false;
    let rate = 1;
    let lastNotified = -1;
    const listeners = new Set<() => void>();
    const notify = () => listeners.forEach((l) => l());
    const tick = () => {
      if (!element) return;
      time = element.currentTime;
      // Ten updates a second is smooth enough for a playhead.
      if (Math.abs(time - lastNotified) >= 0.1) {
        lastNotified = time;
        notify();
      }
      if (playing) frame = requestAnimationFrame(tick);
    };
    const sync = () => {
      if (!element) return;
      playing = !element.paused && !element.ended;
      time = element.currentTime;
      lastNotified = time;
      cancelAnimationFrame(frame);
      if (playing) frame = requestAnimationFrame(tick);
      notify();
    };
    const events = ["play", "pause", "ended", "seeked", "loadedmetadata"];
    const start = () =>
      void element
        ?.play()
        .catch(() =>
          error.current("The recording couldn't be played. Try again."),
        );
    return {
      attach(next) {
        if (element === next) return;
        if (element)
          events.forEach((e) => element!.removeEventListener(e, sync));
        cancelAnimationFrame(frame);
        element = next;
        if (element) {
          events.forEach((e) => element!.addEventListener(e, sync));
          element.playbackRate = rate;
        }
        sync();
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      time: () => time,
      playing: () => playing,
      rate: () => rate,
      playFrom(seconds) {
        if (!element) return;
        element.currentTime = Math.max(0, seconds);
        start();
      },
      seek(seconds) {
        if (!element) return;
        element.currentTime = Math.max(0, seconds);
        time = element.currentTime;
        notify();
      },
      toggle() {
        if (!element) return;
        if (element.paused) start();
        else element.pause();
      },
      pause: () => element?.pause(),
      setRate(next) {
        rate = next;
        if (element) element.playbackRate = next;
        notify();
      },
    };
  }, []);
}

export function usePlayerState(player: Player) {
  const time = useSyncExternalStore(player.subscribe, player.time);
  const playing = useSyncExternalStore(player.subscribe, player.playing);
  const rate = useSyncExternalStore(player.subscribe, player.rate);
  return { time, playing, rate };
}

/** Index of the last item starting at or before the playhead; -1 if none. */
export function useActiveIndex(player: Player, starts: number[]) {
  const find = () => {
    const t = player.time() + 0.05;
    let lo = 0;
    let hi = starts.length - 1;
    let found = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (starts[mid] <= t) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  };
  const [index, setIndex] = useState(find);
  const latest = useRef(find);
  latest.current = find;
  useEffect(() => {
    setIndex(latest.current());
    return player.subscribe(() => setIndex(latest.current()));
  }, [player, starts]);
  return index;
}
