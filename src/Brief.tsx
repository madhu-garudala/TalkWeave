import { useState } from "react";
import {
  AlertCircle,
  ChevronDown,
  LoaderCircle,
  Quote,
  Sparkles,
} from "lucide-react";
import type { Config, Session } from "../shared/types";
import type { Actions } from "./SessionView";

/**
 * A page of text, summarised. Not a talk: there is no recording behind it,
 * so nothing here has a time, a player or a transcript.
 */
export function BriefView({
  s,
  config,
  actions,
}: {
  s: Session;
  config: Config;
  actions: Actions;
}) {
  const [showText, setShowText] = useState(false);
  const brief = s.brief!;
  const { source, result } = brief;
  const running = s.job.status === "running";
  const failed = s.job.status === "error" || s.job.status === "cancelled";
  const write = () =>
    actions.update("Starting", `/sessions/${s.id}/brief`, "POST", {});
  return (
    <article className="brief">
      <p className="soft brief-source">
        A brief of{" "}
        {source.url ? (
          <a href={source.url} target="_blank" rel="noreferrer">
            {source.site}
          </a>
        ) : (
          "text you pasted"
        )}
        {source.author && ` · ${source.author}`}
        {" · "}
        {Math.max(1, Math.round(brief.text.split(/\s+/).length / 230))} min read
      </p>
      {running && (
        <section className="card weaving" role="status">
          <h2>
            <LoaderCircle className="spin" size={20} />
            Reading the page and writing the brief
          </h2>
          <p className="soft small">You can leave this page; it keeps going.</p>
          <button
            className="link"
            onClick={() =>
              void actions.update(
                "Stopping",
                `/sessions/${s.id}/cancel`,
                "POST",
              )
            }
          >
            Stop
          </button>
        </section>
      )}
      {failed && !running && (
        <p className="notice warn" role="alert">
          <AlertCircle size={16} />
          <span>{s.job.error || "The brief wasn't written."}</span>
        </p>
      )}
      {!config.configured && !result && (
        <p className="notice">
          <AlertCircle size={16} />
          <span>
            Writing a brief needs an OpenAI key. Add <code>OPENAI_API_KEY</code>{" "}
            to the <code>.env</code> file in the TalkWeave folder and restart.
            The page's text is saved here meanwhile.
          </span>
        </p>
      )}
      {result && (
        <>
          <p className="brief-summary">{result.summary}</p>
          {result.sections.map((section, i) => (
            <section key={i} className="brief-section">
              <h2>{section.heading}</h2>
              <ul>
                {section.points.map((point, n) => (
                  <li key={n}>{point}</li>
                ))}
              </ul>
            </section>
          ))}
          {result.quotes.length > 0 && (
            <section className="brief-section">
              <h2>In its own words</h2>
              {result.quotes.map((quote, i) => (
                <blockquote key={i}>
                  <Quote size={14} />
                  {quote}
                </blockquote>
              ))}
            </section>
          )}
          {result.links.length > 0 && (
            <section className="brief-section">
              <h2>Links from the page</h2>
              <ul>
                {result.links.map((link) => (
                  <li key={link.url}>
                    <a href={link.url} target="_blank" rel="noreferrer">
                      {link.label}
                    </a>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <p className="soft small">
            AI-written from the page's text
            {` on ${new Date(result.generatedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}`}
            . It can be wrong; check anything important against the page.
          </p>
        </>
      )}
      {!running && s.mode !== "fixture" && (
        <div className="button-row">
          <button
            className={result ? "button" : "primary big"}
            disabled={actions.locked || !config.configured}
            onClick={() => void write()}
          >
            <Sparkles size={16} />
            {result
              ? "Write it again"
              : failed
                ? "Try again"
                : "Write the brief"}
          </button>
        </div>
      )}
      <button
        className="link disclosure"
        aria-expanded={showText}
        onClick={() => setShowText((v) => !v)}
      >
        <ChevronDown size={14} />
        The text this is written from
      </button>
      {showText && <pre className="brief-text">{brief.text}</pre>}
      <p className="soft small foot">
        The page's text is sent to OpenAI to be summarised. Everything else in
        this notebook stays on this computer.
      </p>
    </article>
  );
}
