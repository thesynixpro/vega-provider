import { Post, ProviderContext } from "../types";
import { site } from "./config";

const clean = (value: string) => (value || "").replace(/\s+/g, " ").trim();

const absolute = (base: string, value?: string) => {
  if (!value) return "";
  try {
    return new URL(value, base).href;
  } catch {
    return "";
  }
};

const IMG_SKIP = /^data:image\/gif/i;

function buildUrl(filter: string, page: number): string {
  let root = filter && filter.length ? filter : "/homepage/";
  if (!/^https?:/i.test(root)) root = absolute(site.baseUrl, root) || site.baseUrl;
  if (page <= 1) return root;
  // Search results paginate with ?page=N, everything else with /page/N/.
  if (/\/search\//i.test(root)) {
    return root.replace(/\/$/, "").replace(/[?&]page=\d+/, "") + "?page=" + page;
  }
  if (/[?&]/.test(root)) {
    return root.replace(/\/$/, "") + (root.includes("&") ? "&" : "&") + "page=" + page;
  }
  return root.replace(/\/?$/, "/") + "page/" + page + "/";
}

function extractTitle($: any, a: any): string {
  let title = clean(a.attr("title") || "");
  if (!title) title = clean(a.find("[data-nt-title]").first().text());
  if (!title) title = clean(a.find("[data-en-title]").first().text());
  if (!title) title = clean(a.text());
  return title;
}

function extractImage($: any, a: any): string {
  let scope = a;
  for (let i = 0; i < 4; i++) {
    const img = scope.find("img").first();
    if (img.length) {
      const src =
        img.attr("data-src") ||
        img.attr("data-lazy-src") ||
        img.attr("data-original") ||
        img.attr("src") ||
        "";
      if (src && !IMG_SKIP.test(src)) {
        const abs = absolute(site.baseUrl, src);
        if (abs) return abs;
      }
    }
    scope = scope.parent();
    if (!scope.length) break;
  }
  return "";
}

async function fetchPosts(
  url: string,
  signal: AbortSignal | undefined,
  providerContext: ProviderContext
): Promise<Post[]> {
  const response = await providerContext.axios.get(url, {
    headers: { ...providerContext.commonHeaders, Referer: site.baseUrl },
    timeout: 25000,
    signal,
  });
  const html =
    typeof response.data === "string" ? response.data : String(response.data ?? "");
  const $ = providerContext.cheerio.load(html);

  const out: Post[] = [];
  const seen = new Set<string>();
  $("a[href]").each((_: number, node: any) => {
    const a = $(node);
    const href = absolute(url, a.attr("href"));
    if (!href || !/\/anime\/[^/]+\/?$/i.test(href)) return;
    if (seen.has(href)) return;
    const title = extractTitle($, a);
    if (!title || title.length < 2) return;
    seen.add(href);
    out.push({ title, link: href, image: extractImage($, a) });
  });
  return out;
}

export const getPosts = async function ({
  filter,
  page,
  signal,
  providerContext,
}: {
  filter: string;
  page: number;
  providerValue: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const url = buildUrl(filter, page);
  return fetchPosts(url, signal, providerContext);
};

export const getSearchPosts = async function ({
  searchQuery,
  page,
  signal,
  providerContext,
}: {
  searchQuery: string;
  page: number;
  providerValue: string;
  signal: AbortSignal;
  providerContext: ProviderContext;
}): Promise<Post[]> {
  const url = buildUrl("/search/" + encodeURIComponent(searchQuery.trim()), page);
  return fetchPosts(url, signal, providerContext);
};
