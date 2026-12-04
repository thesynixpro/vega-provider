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

const baseHeaders = (referer: string) => ({
  ...siteHeaders(),
  Referer: referer,
});

const siteHeaders = () => ({
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
});

async function fetchPage(
  url: string,
  providerContext: ProviderContext,
  signal?: AbortSignal
): Promise<string> {
  const response = await providerContext.axios.get(url, {
    headers: {
      ...providerContext.commonHeaders,
      ...baseHeaders(site.baseUrl),
    },
    timeout: 20000,
    signal,
  });
  return typeof response.data === "string"
    ? response.data
    : String(response.data ?? "");
}

// Extracts post cards from the Kiranime theme.
// Every listing card (homepage h3 + archive h2, and search preview cards)
// contains a `.kira-anime` block with the poster/play link and a sibling
// title block with `h2 a` / `h3 a` (optionally `[data-nt-title]`).
function extractPosts(
  html: string,
  pageUrl: string,
  providerContext: ProviderContext
): Post[] {
  const $ = providerContext.cheerio.load(html);
  const results = new Map<string, Post>();

  $(".kira-anime").each((_, node) => {
    const el = $(node);
    const play = el.find("a[data-tippy-trigger][href]").first();
    const link = absolute(pageUrl, play.attr("href"));
    if (
      !link ||
      !/^https?:\/\//i.test(link) ||
      new URL(link).hostname !== new URL(site.baseUrl).hostname ||
      results.has(link)
    ) {
      return;
    }

    // The title block is the sibling of `.kira-anime` inside the card wrapper.
    const card = el.parent();
    const titleAnchor = card.find("h2 a[href], h3 a[href]").first();

    const title = clean(
      card.find("[data-nt-title]").first().text() ||
        titleAnchor.text() ||
        play.attr("title") ||
        el.find("img").first().attr("alt") ||
        ""
    );

    if (!title || title.length < 2) return;

    const img = el.find("img").first();
    const image = absolute(
      pageUrl,
      img.attr("data-src") ||
        img.attr("data-lazy-src") ||
        img.attr("data-original") ||
        img.attr("src") ||
        ""
    );

    results.set(link, { title, link, image });
  });

  return Array.from(results.values()).slice(0, 60);
}

// True for the archive taxonomies that render server-side with /page/N/.
const isArchivePath = (path: string) =>
  /(?:^|\/)(genre|anime_attribute|tag|studio|producer|anime-type)\//.test(path);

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
  const root = /^https?:\/\//i.test(filter || "")
    ? filter
    : absolute(site.baseUrl, filter || "/") || site.baseUrl;

  // Homepage (`/`) has no server-side pagination (verified: ?paged=2 → 404).
  if (page > 1 && !isArchivePath(root)) return [];

  // Archive taxonomies paginate via `/page/N/` (verified on genre/attribute).
  const url =
    page > 1 ? root.replace(/\/?$/, "/") + `page/${page}/` : root;

  const html = await fetchPage(url, providerContext, signal);

  return extractPosts(html, url, providerContext);
};

// Search is backed by the WordPress REST API (verified: `?search=overflow`
// returns exactly the correct titles and paginates with `&page=N`).
// Many titles have `featured_media: 0`, so the poster only exists when the
// `_embed=wp:featuredmedia` attachment is present; otherwise we fall back to
// the site's own placeholder image.
const FALLBACK_IMAGE = `${site.baseUrl}wp-content/themes/kiranime_pro/screenshot.jpg`;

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
  const url = new URL("wp-json/wp/v2/anime", site.baseUrl);
  url.searchParams.set("search", searchQuery || "");
  url.searchParams.set("page", String(page || 1));
  url.searchParams.set("per_page", "24");
  url.searchParams.set("_embed", "wp:featuredmedia");
  url.searchParams.set("_fields", "link,title,featured_media,_embedded");

  try {
    const response = await providerContext.axios.get(url.href, {
      headers: {
        ...providerContext.commonHeaders,
        ...siteHeaders(),
        Accept: "application/json",
      },
      timeout: 20000,
      signal,
    });

    const items = Array.isArray(response.data) ? response.data : [];
    const posts: Post[] = [];

    for (const item of items) {
      const title = clean(item?.title?.rendered || "");
      const link = item?.link || "";
      if (!title || !link) continue;

      const embedded =
        item?._embedded?.["wp:featuredmedia"]?.[0]?.source_url || "";
      const image = absolute(url.href, embedded) || FALLBACK_IMAGE;

      if (posts.some((p) => p.link === link)) continue;
      posts.push({ title, link, image });
    }

    return posts.slice(0, 60);
  } catch {
    // No results / blocked / empty page → return empty list.
    return [];
  }
};
