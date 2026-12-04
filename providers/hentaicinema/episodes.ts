import { EpisodeLink, ProviderContext } from "../types";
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

export const getEpisodes = async function ({ url, providerContext }: {
  url: string; providerContext: ProviderContext;
}): Promise<EpisodeLink[]> {
  const pageUrl = /^https?:\/\//i.test(url)
    ? url
    : absolute(site.baseUrl, url) || site.baseUrl;

  const response = await providerContext.axios.get(pageUrl, {
    headers: {
      ...providerContext.commonHeaders,
      "User-Agent":
        "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      Referer: site.baseUrl,
    },
    timeout: 20000,
  });

  const html =
    typeof response.data === "string" ? response.data : String(response.data ?? "");

  const $ = providerContext.cheerio.load(html);
  const results = new Map<string, EpisodeLink>();

  $('a[href*="/watch/"]').each((_, node) => {
    const a = $(node);
    const href = absolute(pageUrl, a.attr("href"));
    const inSwiper = a.closest(".swiper-episode-anime").length > 0;
    const titleAttr = clean(a.attr("title") || "");
    // Skip the "Watch Now" button unless this is a real episode link.
    if (!inSwiper && !/Episode\s*\d+|E\s*\d+|Ep\.?\s*\d+/i.test(titleAttr)) {
      return;
    }
    if (
      !href ||
      !/^https?:/i.test(href) ||
      !href.includes("/watch/") ||
      results.has(href)
    ) {
      return;
    }

    let title = clean(a.attr("title") || a.text() || "");

    // Normalise: "Overflow Hindi Dubbed Episode 8" → "Episode 8"
    const epMatch =
      title.match(/Episode\s*\d+/i) ||
      title.match(/E\s*\d+(?!\w)/i) ||
      title.match(/Ep\.?\s*\d+/i);
    if (epMatch) {
      title = epMatch[0].replace(/^E\s+/i, "Episode ").replace(/^Ep\.?\s+/i, "Episode ");
    }

    const thumb = a.find("img").first();
    const image = absolute(
      pageUrl,
      thumb.attr("data-src") ||
        thumb.attr("src") ||
        a.attr("data-thumb") ||
        ""
    );

    results.set(href, {
      title: title || "Watch",
      link: href,
      image: image || undefined,
    });
  });

  return Array.from(results.values());
};
