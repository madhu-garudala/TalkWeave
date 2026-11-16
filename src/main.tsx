import { StrictMode, useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { AlertCircle, Moon, Sun, X } from "lucide-react";
import type { Config } from "../shared/types";
import { loadConfig } from "./api";
import { Home } from "./Home";
import { SessionView } from "./SessionView";
import "./style.css";

type Toast = { id: number; message: string; kind: "error" | "info" };
const sessionRoute = () =>
  /^#\/s\/([0-9a-f-]{36})$/i.exec(location.hash)?.[1] ?? "";

function Logo() {
  return (
    <svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true">
      <path
        d="M3 11c6 0 7 10 13 10s7-10 13-10"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
        strokeLinecap="round"
        opacity=".45"
      />
      <path
        d="M3 21c6 0 7-10 13-10s7 10 13 10"
        fill="none"
        stroke="var(--thread)"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function App() {
  const [config, setConfig] = useState<Config | null>(null);
  const [failed, setFailed] = useState("");
  const [id, setId] = useState(sessionRoute);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [theme, setTheme] = useState(
    () => localStorage.getItem("talkweave-theme") || "dark",
  );
  // Set when "Start listening" was pressed for this notebook; never survives a reload.
  const listenFor = useRef("");
  const nextToast = useRef(1);

  useEffect(() => {
    loadConfig().then(setConfig, (e) =>
      setFailed(e instanceof Error ? e.message : "TalkWeave couldn't start."),
    );
    const route = () => setId(sessionRoute());
    window.addEventListener("hashchange", route);
    return () => window.removeEventListener("hashchange", route);
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("talkweave-theme", theme);
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", theme === "dark" ? "#14110f" : "#f6f1e9");
  }, [theme]);

  const toast = useCallback(
    (message: string, kind: Toast["kind"] = "error") => {
      const item = { id: nextToast.current++, message, kind };
      // Showing the same failure three times doesn't make it clearer.
      setToasts((all) =>
        [...all.filter((t) => t.message !== message), item].slice(-3),
      );
      window.setTimeout(
        () => setToasts((all) => all.filter((t) => t !== item)),
        kind === "error" ? 9000 : 5000,
      );
    },
    [],
  );
  const open = useCallback((next: string, listen = false) => {
    listenFor.current = listen ? next : "";
    location.hash = `#/s/${next}`;
    window.scrollTo({ top: 0 });
  }, []);
  const home = useCallback(() => {
    listenFor.current = "";
    location.hash = "#/";
    window.scrollTo({ top: 0 });
  }, []);

  return (
    <>
      <header className="app-bar">
        <a
          className="brand"
          href="#/"
          onClick={(e) => {
            // Leaving mid-recording is handled by the notebook itself.
            if (id) e.preventDefault();
            if (id)
              document
                .querySelector<HTMLButtonElement>(".session-head .back")
                ?.click();
          }}
        >
          <Logo />
          TalkWeave
        </a>
        <button
          className="icon"
          onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
          aria-label={
            theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
          }
        >
          {theme === "dark" ? <Sun size={17} /> : <Moon size={17} />}
        </button>
      </header>
      {failed ? (
        <main className="page narrow">
          <div className="empty">
            <h1>TalkWeave isn't responding</h1>
            <p>{failed}</p>
            <button className="primary" onClick={() => location.reload()}>
              Reload
            </button>
          </div>
        </main>
      ) : !config ? (
        <main className="page narrow" />
      ) : id ? (
        <SessionView
          key={id}
          id={id}
          config={config}
          autoListen={listenFor.current === id}
          toast={toast}
          home={home}
        />
      ) : (
        <Home config={config} open={open} toast={toast} />
      )}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div
            key={t.id}
            className={"toast " + t.kind}
            role={t.kind === "error" ? "alert" : "status"}
          >
            <AlertCircle size={17} />
            <span>{t.message}</span>
            <button
              className="icon"
              aria-label="Dismiss"
              onClick={() => setToasts((all) => all.filter((v) => v !== t))}
            >
              <X size={15} />
            </button>
          </div>
        ))}
      </div>
    </>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
