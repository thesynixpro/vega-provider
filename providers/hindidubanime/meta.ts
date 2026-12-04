import { Info, ProviderContext } from "../types";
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

const EP_NUM_RE = /episode[-\s]*(\d+)/i;
const IMG_SKIP = /^data:image/i;

function episodeNumber(href: string): number {
  const m = href.match(EP_NUM_RE);
  return m ? parseInt(m[1], 10) : 0;
}

export const getMeta = async function ({
  link,
  providerContext,
}: {
  link: string;
  providerContext: ProviderContext;
}): Promise<Info> {
  const url = /^https?:\/\//i.test(link) ? link : absolute(site.baseUrl, link) || site.baseUrl;
  const response = await providerContext.axios.get(url, {
    headers: { ...providerContext.commonHeaders, Referer: site.baseUrl },
    timeout: 25000,
  });
  const html =
    typeof response.data === "string" ? response.data : String(response.data ?? "");
  const $ = providerContext.cheerio.load(html);

  const title = clean(
    $('meta[property="og:title"]').attr("content") ||
      $("h1").first().text() ||
      $("title").text() ||
      site.name
  );
  const synopsis = clean(
    $('meta[property="og:description"]').attr("content") ||
      $('meta[name="description"]').attr("content") ||
      ""
  );

  let image = "";
  $("img").each((_: number, node: any) => {
    if (image) return;
    const el = $(node);
    const src =
      el.attr("data-src") || el.attr("data-lazy-src") || el.attr("src") || "";
    if (src && !IMG_SKIP.test(src) && /^https?:/i.test(absolute(url, src))) {
      image = absolute(url, src);
    }
  });
  if (!image) {
    image = absolute(
      url,
      $('meta[property="og:image"]').attr("content") || ""
    );
  }

  // Episodes are listed on the anime page as /watch/ links.
  const eps: { title: string; link: string; num: number }[] = [];
  const seen = new Set<string>();
  $("a[href]").each((_: number, node: any) => {
    const a = $(node);
    const href = absolute(url, a.attr("href"));
    if (!href || !/\/watch\/[^/?#]+\/?$/i.test(href) || seen.has(href)) return;
    seen.add(href);
    const label = clean(a.attr("title") || a.text() || "");
    const num = episodeNumber(href);
    eps.push({
      title: label || "Episode " + (num || eps.length + 1),
      link: href,
      num,
    });
  });
  eps.sort((a, b) => (a.num || 0) - (b.num || 0));

  const directLinks = eps.map((e) => ({
    title: e.title,
    link: e.link,
    type: "series" as const,
  }));

  const linkList =
    directLinks.length > 0
      ? [{ title: "Episodes", directLinks }]
      : [
          {
            title: "Watch",
            directLinks: [{ title: "Open", link: url, type: "movie" as const }],
          },
        ];

  return {
    title,
    synopsis,
    image,
    imdbId: "",
    type: "series",
    webUrl: url,
    linkList,
  };
};
