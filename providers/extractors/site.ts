import { Post, Info, Stream, EpisodeLink, ProviderContext } from "../types";

export interface SiteConfig {
  name: string;
  baseUrl: string;
  searchPath?: string;
}

const clean = (value: string) => (value || "").replace(/\s+/g, " ").trim();
const absolute = (base: string, value?: string) => {
  if (!value) return "";
  try { return new URL(value, base).href; } catch { return ""; }
};
const isMedia = (url: string) => /\.(m3u8|mp4|mpd|webm)(?:$|[?#])/i.test(url);

async function getHtml(url: string, ctx: ProviderContext, signal?: AbortSignal): Promise<string> {
  const response = await ctx.axios.get(url, {
    headers: { ...ctx.commonHeaders, Referer: url },
    signal,
    timeout: 25000,
  });
  return typeof response.data === "string" ? response.data : String(response.data ?? "");
}

function cardsFromHtml(html: string, baseUrl: string, ctx: ProviderContext): Post[] {
  const $ = ctx.cheerio.load(html);
  const found = new Map<string, Post>();
  const selectors = [
    "article", ".post", ".bs", ".bsx", ".film", ".anime", ".item",
    ".post-item", ".entry", ".listing-item", ".video-item", ".result-item",
    ".listupd .bs", ".movies-list .item", ".anime-list .item"
  ];
  let nodes = $(selectors.join(",")).toArray();
  if (!nodes.length) nodes = $("a[href]").toArray();

  for (const node of nodes) {
    const el = $(node);
    const anchor = el.is("a") ? el : el.find("a[href]").first();
    const link = absolute(baseUrl, anchor.attr("href"));
    if (!link || !/^https?:/i.test(link) || link === baseUrl || found.has(link)) continue;
    const title = clean(
      anchor.attr("title") ||
      el.find("[title]").first().attr("title") ||
      el.find(".tt, .title, .entry-title, h2, h3, h4").first().text() ||
      anchor.text()
    );
    if (!title || title.length < 2) continue;
    const imageNode = el.find("img").first();
    const image = absolute(baseUrl,
      imageNode.attr("data-src") || imageNode.attr("data-lazy-src") ||
      imageNode.attr("data-original") || imageNode.attr("src") || ""
    );
    found.set(link, { title, link, image });
  }
  return [...found.values()].slice(0, 60);
}

export async function posts(config: SiteConfig, filter: string, page: number, ctx: ProviderContext, signal?: AbortSignal): Promise<Post[]> {
  const root = filter && /^https?:/i.test(filter) ? filter : absolute(config.baseUrl, filter || "/");
  const url = page > 1
    ? (root.includes("?") ? `${root}${root.includes("&") ? "&" : "&"}paged=${page}` : root.replace(/\/?$/, "/") + `page/${page}/`)
    : root;
  const html = await getHtml(url, ctx, signal);
  return cardsFromHtml(html, url, ctx);
}

export async function search(config: SiteConfig, query: string, page: number, ctx: ProviderContext, signal?: AbortSignal): Promise<Post[]> {
  const searchUrl = absolute(config.baseUrl, config.searchPath || "/?s=") + encodeURIComponent(query);
  const url = page > 1 ? searchUrl + `&paged=${page}` : searchUrl;
  const html = await getHtml(url, ctx, signal);
  return cardsFromHtml(html, url, ctx);
}

export async function meta(config: SiteConfig, link: string, ctx: ProviderContext): Promise<Info> {
  const url = absolute(config.baseUrl, link);
  const html = await getHtml(url, ctx);
  const $ = ctx.cheerio.load(html);
  const title = clean(
    $('meta[property="og:title"]').attr("content") ||
    $("h1").first().text() || $("title").text() || config.name
  );
  const image = absolute(url,
    $('meta[property="og:image"]').attr("content") ||
    $('meta[name="twitter:image"]').attr("content") ||
    $("article img, .poster img, .thum, .thumb img").first().attr("src") || ""
  );
  const synopsis = clean(
    $('meta[name="description"]').attr("content") ||
    $('meta[property="og:description"]').attr("content") ||
    $(".synopsis, .description, .entry-content, .summary").first().text()
  );
  const links = new Map<string, {title: string; link: string; type: "movie" | "series"}>();
  $("a[href]").each((_, node) => {
    const a = $(node);
    const href = absolute(url, a.attr("href"));
    const text = clean(a.text() || a.attr("title") || "");
    if (!href || !text || !/^https?:/i.test(href)) return;
    if (/episode|ep\s*\d+|watch|play|season|download/i.test(text + " " + href)) {
      if (href !== url) links.set(href, { title: text.slice(0, 100), link: href, type: "series" });
    }
  });
  const directLinks = [...links.values()].slice(0, 100);
  const isSeries = directLinks.length > 0 || /series|tv|anime/i.test(title);
  return {
    title,
    image,
    synopsis,
    imdbId: "",
    type: isSeries ? "series" : "movie",
    webUrl: url,
    linkList: directLinks.length
      ? [{ title: "Episodes / Watch links", directLinks }]
      : [{ title: "Watch", directLinks: [{ title: "Open source page", link: url, type: "movie" }] }]
  };
}

export async function episodes(url: string, ctx: ProviderContext): Promise<EpisodeLink[]> {
  const html = await getHtml(url, ctx);
  const $ = ctx.cheerio.load(html);
  const results: EpisodeLink[] = [];
  const seen = new Set<string>();
  $("a[href]").each((_, node) => {
    const a = $(node);
    const href = absolute(url, a.attr("href"));
    const title = clean(a.text() || a.attr("title") || "");
    if (!href || !title || seen.has(href)) return;
    if (/episode|ep\s*\d+|watch/i.test(title + " " + href)) {
      seen.add(href);
      results.push({ title, link: href });
    }
  });
  return results.slice(0, 150);
}

export async function streams(link: string, ctx: ProviderContext, signal?: AbortSignal): Promise<Stream[]> {
  const url = absolute("https://example.com/", link);
  const html = await getHtml(url, ctx, signal);
  const $ = ctx.cheerio.load(html);
  const results = new Map<string, Stream>();
  const add = (raw: string, server: string) => {
    const target = absolute(url, raw);
    if (!target || !/^https?:/i.test(target) || results.has(target)) return;
    const type = /\.m3u8(?:$|[?#])/i.test(target) ? "m3u8" :
      /\.mpd(?:$|[?#])/i.test(target) ? "mpd" :
      /\.(mp4|webm)(?:$|[?#])/i.test(target) ? "mp4" : "iframe";
    results.set(target, { server, link: target, type, quality: "Auto" });
  };
  $("video source, source[src], video[src]").each((_, node) => add($(node).attr("src") || "", "Direct"));
  $("iframe[src]").each((_, node) => add($(node).attr("src") || "", "Embedded player"));
  $("a[href]").each((_, node) => {
    const href = $(node).attr("href") || "";
    if (isMedia(href)) add(href, "Direct");
  });
  const patterns = [
    /(?:file|source|src|hls|playlist)\s*[:=]\s*["']([^"']+\.(?:m3u8|mp4|mpd)(?:\?[^"']*)?)["']/gi,
    /["'](https?:\/\/[^"']+\.(?:m3u8|mp4|mpd)(?:\?[^"']*)?)["']/gi
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html)) !== null) add(match[1], "Page script");
  }
  return [...results.values()].slice(0, 30);
}
