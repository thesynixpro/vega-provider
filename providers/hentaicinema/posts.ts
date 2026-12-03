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
      Accept:
        "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      Referer: site.baseUrl,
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

  // HentaiCinema homepage and search-result card selectors
  let cards = $(
    "#first_load_result > div, .kira-grid-listing > div"
  ).toArray();

  // Fallback if the site changes its outer wrapper
  if (!cards.length) {
    cards = $(".kira-anime").toArray();
  }

  for (const card of cards) {
    const el = $(card);

    // The title link is outside .kira-anime on search results
    const titleAnchor = el.find("h3 a[href]").first();

    // The image/play link is inside .kira-anime
    const animeArea = el.find(".kira-anime").first();

    const playAnchor = animeArea
      .find("a[data-tippy-trigger][href]")
      .first();

    const anchor = titleAnchor.length
      ? titleAnchor
      : playAnchor;

    const link = absolute(pageUrl, anchor.attr("href"));

    if (
      !link ||
      !/^https?:\/\//i.test(link) ||
      new URL(link).hostname !== new URL(site.baseUrl).hostname ||
      results.has(link)
    ) {
      continue;
    }

    const title = clean(
      titleAnchor.find("[data-nt-title]").first().text() ||
      titleAnchor.text() ||
      anchor.attr("title") ||
      animeArea.find("img").first().attr("alt") ||
      ""
    );

    if (!title || title.length < 2) continue;

    const img = animeArea.find("img").first();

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
  // Pagination URL is not confirmed in the supplied HTML.
  if (page > 1) return [];

  let url: string;

  try {
    url =
      filter && /^https?:\/\//i.test(filter)
        ? filter
        : new URL(filter || "/", site.baseUrl).href;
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
  // Pagination URL is not confirmed in the supplied HTML.
  if (page > 1) return [];

  const url = new URL("/search/", site.baseUrl);
  url.searchParams.set("s_keyword", searchQuery);

  const html = await fetchPage(
    url.href,
    providerContext,
    signal
  );

  return extractPosts(html, url.href, providerContext);
};