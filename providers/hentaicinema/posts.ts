
import { Post, ProviderContext } from "../types";
import { site } from "./config";

const clean = (value: string) =>
  (value || "").replace(/\s+/g, " ").trim();

const absolute = (base: string, value?: string) => {
  if (!value) return "";
  try {
    return new URL(value, base).href;
  } catch {
    return "";
  }
};

async function fetchPage(
  url: string,
  providerContext: ProviderContext,
  signal?: AbortSignal
): Promise<string> {
  const response = await providerContext.axios.get(url, {
    headers: {
      ...providerContext.commonHeaders,
      "User-Agent":
        "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36",
      "Accept":
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Referer": site.baseUrl,
    },
    timeout: 20000,
    signal,
  });

  return typeof response.data === "string"
    ? response.data
    : String(response.data ?? "");
}

function extractPosts(
  html: string,
  pageUrl: string,
  providerContext: ProviderContext
): Post[] {
  const $ = providerContext.cheerio.load(html);
  const results = new Map<string, Post>();

  const selectors = [
    ".bs",
    ".bsx",
    ".listupd .bs",
    ".listupd .bsx",
    ".post",
    ".post-item",
    ".anime-item",
    ".film",
    ".item",
    "article"
  ];

  let cards = $(selectors.join(",")).toArray();

  if (!cards.length) {
    cards = $("main a[href], #content a[href], .site-main a[href]").toArray();
  }

  for (const card of cards) {
    const el = $(card);
    const anchor = el.is("a")
      ? el
      : el.find("a[href]").first();

    const link = absolute(pageUrl, anchor.attr("href"));

    if (
      !link ||
      !/^https?:\/\//i.test(link) ||
      link === site.baseUrl ||
      results.has(link)
    ) {
      continue;
    }

    const title = clean(
      anchor.attr("title") ||
      el.find(".tt, .title, .entry-title, h2, h3, h4")
        .first()
        .text() ||
      el.find("img").first().attr("alt") ||
      anchor.text()
    );

    if (!title || title.length < 2) continue;

    const img = el.find("img").first();

    const image = absolute(
      pageUrl,
      img.attr("data-src") ||
      img.attr("data-lazy-src") ||
      img.attr("data-original") ||
      img.attr("src") ||
      ""
    );

    results.set(link, {
      title,
      link,
      image,
    });
  }

  return Array.from(results.values()).slice(0, 60);
}

export const getPosts = async function ({
  filter,
  page,
  providerValue,
  signal,
  providerContext,
}: {
  filter: string;
  page: number;
  providerValue: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  let url: string;

  try {
    const root = filter && /^https?:\/\//i.test(filter)
      ? filter
      : new URL(filter || "/", site.baseUrl).href;

    const parsed = new URL(root);

    if (page > 1) {
      if (parsed.search) {
        parsed.searchParams.set("paged", String(page));
      } else {
        parsed.pathname = parsed.pathname.replace(/\/?$/, "/") +
          `page/${page}/`;
      }
    }

    url = parsed.href;
  } catch {
    url = site.baseUrl;
  }

  const html = await fetchPage(url, providerContext, signal);

  return extractPosts(html, url, providerContext);
};

export const getSearchPosts = async function ({
  searchQuery,
  page,
  providerValue,
  signal,
  providerContext,
}: {
  searchQuery: string;
  page: number;
  providerValue: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const url = new URL("/?s=", site.baseUrl);
  url.searchParams.set("s", searchQuery);

  if (page > 1) {
    url.searchParams.set("paged", String(page));
  }

  const html = await fetchPage(
    url.href,
    providerContext,
    signal
  );

  return extractPosts(html, url.href, providerContext);
};
