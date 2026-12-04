import { EpisodeLink, ProviderContext } from "../types";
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

export const getEpisodes = async function ({
  url,
  providerContext,
}: {
  url: string;
  providerContext: ProviderContext;
}): Promise<EpisodeLink[]> {
  const target = /^https?:\/\//i.test(url) ? url : absolute(site.baseUrl, url) || site.baseUrl;
  const response = await providerContext.axios.get(target, {
    headers: { ...providerContext.commonHeaders, Referer: site.baseUrl },
    timeout: 25000,
  });
  const html =
    typeof response.data === "string" ? response.data : String(response.data ?? "");
  const $ = providerContext.cheerio.load(html);

  const out: { title: string; link: string; num: number }[] = [];
  const seen = new Set<string>();
  $("a[href]").each((_: number, node: any) => {
    const a = $(node);
    const href = absolute(target, a.attr("href"));
    if (!href || !/\/watch\/[^/?#]+\/?$/i.test(href) || seen.has(href)) return;
    seen.add(href);
    const label = clean(a.attr("title") || a.text() || "");
    const numMatch = href.match(EP_NUM_RE);
    const num = numMatch ? parseInt(numMatch[1], 10) : 0;
    out.push({ title: label || "Episode " + (num || out.length + 1), link: href, num });
  });
  out.sort((a, b) => (a.num || 0) - (b.num || 0));

  return out.map((e) => ({ title: e.title, link: e.link }));
};
