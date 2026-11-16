import type { Config, Session } from "../shared/types";

let token = "";

export async function loadConfig(): Promise<Config> {
  const res = await fetch("/api/config");
  if (!res.ok)
    throw new Error("TalkWeave is still starting. Reload in a moment.");
  const value = (await res.json()) as Config & { token: string };
  token = value.token;
  return value;
}

/**
 * The server hands out a fresh write token every time it starts. If it was
 * restarted while this tab stayed open, fetch the new one and try once more
 * rather than failing a save the user cannot repeat (like a recording).
 */
export async function api<T>(
  url: string,
  method = "GET",
  body?: unknown,
  retry = true,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch("/api" + url, {
      method,
      headers: {
        ...(body instanceof FormData || body === undefined
          ? {}
          : { "Content-Type": "application/json" }),
        "X-TalkWeave-Token": token,
      },
      body:
        body instanceof FormData
          ? body
          : body === undefined
            ? undefined
            : JSON.stringify(body),
      signal,
    });
  } catch {
    throw new Error(
      "Can't reach TalkWeave on this computer. Check that it is still running in your terminal.",
    );
  }
  if (res.status === 204) return undefined as T;
  if (!res.ok) {
    const value = await res.json().catch(() => ({}));
    if (res.status === 403 && value.error === "stale-token" && retry) {
      await loadConfig();
      return api<T>(url, method, body, false, signal);
    }
    // The status tells a caller that retries whether trying again can help.
    throw Object.assign(
      new Error(
        value.error === "stale-token"
          ? "TalkWeave was restarted. Reload this page and try again."
          : value.error || "Something went wrong.",
      ),
      { status: res.status },
    );
  }
  return res.json();
}

export const mediaUrl = (s: Pick<Session, "id">, file: string) =>
  `/api/sessions/${s.id}/media/${encodeURIComponent(file)}`;

/** "+05:30"-style UTC offset of this browser right now. */
export function browserOffset(date = new Date()) {
  const minutes = -date.getTimezoneOffset();
  const abs = Math.abs(minutes);
  return (
    (minutes < 0 ? "-" : "+") +
    String(Math.floor(abs / 60)).padStart(2, "0") +
    ":" +
    String(abs % 60).padStart(2, "0")
  );
}
