import { Info, ProviderContext } from "../types";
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

async function getHtml(
  url: string,
  providerContext: ProviderContext
): Promise<string> {
  const response = await providerContext.axios.get(url, {
    headers: {
      ...providerContext.commonHeaders,
      "User-Agent":
        "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      Referer: site.baseUrl,
    },
    timeout: 20000,
  });
  return typeof response.data === "string"
    ? response.data
    : String(response.data ?? "");
}

export const getMeta = async function ({ link, providerContext }: {
  link: string; providerContext: ProviderContext;
}): Promise<Info> {
  const url = /^https?:\/\//i.test(link)
    ? link
    : absolute(site.baseUrl, link) || site.baseUrl;
  const html = await getHtml(url, providerContext);
  const $ = providerContext.cheerio.load(html);

  // Title: prefer the full "… Hindi Subbed/Dubbed" label, fall back to h1.
  const enTitle = clean($("h1 [data-en-title]").first().text());
  const ntTitle = clean($("h1 [data-nt-title]").first().text());
  const title = ntTitle || enTitle || clean($("h1").first().text()) || site.name;

  const image = absolute(
    url,
    $('meta[property="og:image"]').attr("content") ||
      $('meta[property="og:image:secure_url"]').attr("content") ||
      $('meta[name="twitter:image"]').attr("content") ||
      ""
  );

  const synopsis = clean($("[data-synopsis]").first().text());

  // Episode links (server-rendered in the "Episodes" swiper).
  const directLinks: { title: string; link: string; type: "series" }[] = [];
  const seen = new Set<string>();

  $('a[href*="/watch/"]').each((_, node) => {
    const a = $(node);
    const inSwiper = a.closest(".swiper-episode-anime").length > 0;
    const titleAttr = clean(a.attr("title") || "");
    // Skip non-episode links (e.g. the "Watch Now" button) unless the link
    // is inside the episode swiper or carries an "Episode …" title.
    if (!inSwiper && !/Episode\s*\d+|E\s*\d+|Ep\.?\s*\d+/i.test(titleAttr)) {
      return;
    }

    const href = absolute(url, a.attr("href"));
    if (!href || !/^https?:/i.test(href) || seen.has(href)) return;

    let text = titleAttr || clean(a.text() || "");
    // Normalise "… Episode 8" → "Episode 8"
    const epMatch = text.match(/Episode\s*\d+/i) || text.match(/E\s*\d+(?!\w)/i);
    if (epMatch) text = epMatch[0].replace(/^E\s+/i, "Episode ");

    seen.add(href);
    directLinks.push({ title: text || "Watch", link: href, type: "series" });
  });

  const isSeries = directLinks.length > 0;
  const linkList = isSeries
    ? [{ title: "Episodes", directLinks: directLinks.slice(0, 100) }]
    : [{
        title: "Watch",
        directLinks: [{ title: "Watch", link: url, type: "movie" as const }],
      }];

  return {
    title,
    image,
    synopsis,
    imdbId: "",
    type: isSeries ? "series" : "movie",
    webUrl: url,
    linkList,
  };
};
