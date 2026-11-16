// Reading an article: a page with nothing to play. The text is fetched and
// stripped down to what a person would read; it is summarised elsewhere.
import type { Brief } from "../shared/types.js";

const problem = (message: string) =>
  Object.assign(new Error(message), { status: 400 });

export const PAGE_LIMITS = {
  bytes: 4 * 1024 * 1024,
  /** Less than this is a login wall, a cookie notice or an app shell. */
  minText: 600,
  maxText: 150_000,
  links: 150,
};

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  copy: "©",
};
export const decode = (text: string) =>
  text.replace(/&(#x?[0-9a-f]+|[a-z]+\d*);/gi, (all, name: string) => {
    if (name[0] !== "#") return NAMED[name.toLowerCase()] ?? all;
    const code =
      name[1].toLowerCase() === "x"
        ? parseInt(name.slice(2), 16)
        : Number(name.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });

const one = (text: string) => decode(text).replace(/\s+/g, " ").trim();

function meta(html: string, ...names: string[]) {
  for (const name of names)
    for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
      const key = /\b(?:name|property)\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1];
      if (key?.toLowerCase() !== name) continue;
      const value =
        /\bcontent\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ??
        /\bcontent\s*=\s*'([^']*)'/i.exec(tag)?.[1];
      if (value && one(value)) return one(value);
    }
  return "";
}

const blocks = (html: string, tag: string) =>
  html.match(new RegExp(`<${tag}\\b[^>]*>[\\s\\S]*?<\\/${tag}>`, "gi")) || [];

/** Markup to plain paragraphs: headings marked, list items dashed. */
function toText(html: string) {
  return decode(
    html
      .replace(/<br\b[^>]*>/gi, "\n")
      .replace(/<h[1-6]\b[^>]*>/gi, "\n\n## ")
      .replace(/<li\b[^>]*>/gi, "\n- ")
      .replace(
        /<\/?(p|div|section|article|h[1-6]|ul|ol|li|tr|table|blockquote|pre|figure|figcaption|hr|dd|dt)\b[^>]*>/gi,
        "\n\n",
      )
      .replace(/<[^>]*>/g, ""),
  )
    .split("\n")
    .map((line) => line.replace(/[ \t ]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^(##|-)\s*$/gm, "")
    .trim();
}

/** The readable part of a page, with where it came from. */
export function extractArticle(
  html: string,
  url: string,
): Pick<Brief, "source" | "text" | "links"> {
  const host = new URL(url).hostname.replace(/^www\./, "");
  let body = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(
      /<(script|style|title|noscript|svg|template|iframe|form|nav|footer|aside|button|select|dialog)\b[^>]*>[\s\S]*?<\/\1>/gi,
      " ",
    );
  const title =
    meta(html, "og:title", "twitter:title") ||
    one(
      (/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] || "").replace(
        /<[^>]*>/g,
        "",
      ),
    ) ||
    one((blocks(body, "h1")[0] || "").replace(/<[^>]*>/g, ""));
  body = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(body)?.[1] ?? body;
  // The article itself, when the page marks it; else everything left.
  const longest = (tag: string) =>
    blocks(body, tag).sort((a, b) => toText(b).length - toText(a).length)[0];
  const whole = toText(body);
  const marked = longest("article") || longest("main");
  const scope =
    marked && toText(marked).length >= Math.min(whole.length * 0.4, 2000)
      ? marked
      : body;
  const links: Brief["links"] = [];
  const seen = new Set<string>();
  for (const a of scope.matchAll(
    /<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>([\s\S]*?)<\/a>/gi,
  )) {
    const text = one(a[3].replace(/<[^>]*>/g, "")).slice(0, 160);
    let href: URL;
    try {
      href = new URL(decode(a[1] ?? a[2]), url);
    } catch {
      continue;
    }
    href.hash = "";
    if (
      text.length < 3 ||
      !["http:", "https:"].includes(href.protocol) ||
      href.username ||
      href.href.length > 600 ||
      seen.has(href.href) ||
      links.length >= PAGE_LIMITS.links
    )
      continue;
    seen.add(href.href);
    links.push({ text, url: href.href });
  }
  const author = meta(html, "author", "article:author", "twitter:creator");
  return {
    source: {
      url,
      title: title.slice(0, 200) || host,
      site: (meta(html, "og:site_name") || host).slice(0, 80),
      author: /^https?:\/\//i.test(author) ? "" : author.slice(0, 120),
    },
    text: toText(scope).slice(0, PAGE_LIMITS.maxText),
    links,
  };
}

/** Fetch a page and pull out its text. Refuses what cannot be read. */
export async function fetchPage(
  url: string,
  signal?: AbortSignal,
): Promise<Pick<Brief, "source" | "text" | "links">> {
  const unreachable = problem(
    "Couldn't reach that page. Check the link and your connection.",
  );
  let res: Response;
  try {
    res = await fetch(url, {
      redirect: "follow",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(25_000)])
        : AbortSignal.timeout(25_000),
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml,text/plain;q=0.8",
        "Accept-Language": "en",
      },
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw unreachable;
  }
  const wall = problem(
    "That page has nothing to play, and its text can't be read from here (it may want a sign-in or be behind a paywall). Paste the text instead.",
  );
  if ([401, 402, 403, 451].includes(res.status)) throw wall;
  if (!res.ok) throw unreachable;
  const type = (res.headers.get("content-type") || "").toLowerCase();
  if (type && !/text\/html|xhtml|text\/plain/.test(type))
    throw problem(
      "No video or audio was found at that link, and it isn't a page of text either.",
    );
  // Read no more than the limit, however much the page claims to hold.
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      chunks.push(chunk);
      size += chunk.length;
      if (size >= PAGE_LIMITS.bytes) break;
    }
  } catch (e) {
    if (signal?.aborted) throw e;
    throw unreachable;
  }
  const raw = Buffer.concat(chunks).subarray(0, PAGE_LIMITS.bytes);
  const html = raw.toString("utf8");
  const final = /^https?:/.test(res.url) ? res.url : url;
  const page = type.includes("text/plain")
    ? {
        source: {
          url: final,
          title:
            new URL(final).pathname.split("/").filter(Boolean).at(-1) || "",
          site: new URL(final).hostname.replace(/^www\./, ""),
          author: "",
        },
        text: html.trim().slice(0, PAGE_LIMITS.maxText),
        links: [],
      }
    : extractArticle(html, final);
  if (page.text.length < PAGE_LIMITS.minText)
    throw problem(
      "No video or audio was found on that page, and there is too little text on it to summarise (it may want a sign-in, or draw its text with scripts). Paste the text instead.",
    );
  return page;
}
