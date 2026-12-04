import { Stream, ProviderContext } from "../types";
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

const MEDIA_RE =
  /(?:https?:)?\/\/[^\s"'\)<>]+?\.(?:m3u8|mp4|mpd|webm)(?:\?[^\s"'\)<>]*)?/gi;

const BASE64_ID_RE = /^([A-Za-z0-9+/]{1,64}=*):(.+)$/;

// Sandbox-safe base64 decode (no `atob` / Buffer guarantees in Hermes/JSC).
const B64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const decodeBase64 = (input: string): string => {
  const cleanInput = input.replace(/[^A-Za-z0-9+/=]/g, "");
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const chr of cleanInput) {
    if (chr === "=") break;
    const idx = B64_CHARS.indexOf(chr);
    if (idx === -1) continue;
    buffer = (buffer << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((buffer >> bits) & 0xff);
    }
  }
  return out;
};

const headers = (referer: string) => ({
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  Accept:
    "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  Referer: referer,
});

async function getHtml(
  url: string,
  providerContext: ProviderContext,
  referer: string,
  signal?: AbortSignal
): Promise<string> {
  const response = await providerContext.axios.get(url, {
    headers: {
      ...providerContext.commonHeaders,
      ...headers(referer),
    },
    timeout: 15000,
    signal,
  });
  return typeof response.data === "string"
    ? response.data
    : String(response.data ?? "");
}

type Embed = { server: string; url: string };

// Collect every embed for this episode: the active `.episode-player-box`
// iframe plus the DUB-server chips (`span[data-embed-id]` with a base64
// "ServerName:URL" payload).
function collectEmbeds(
  html: string,
  pageUrl: string,
  providerContext: ProviderContext
): Embed[] {
  const $ = providerContext.cheerio.load(html);
  const embeds = new Map<string, Embed>();

  $(".episode-player-box iframe[src]").each((_, node) => {
    const src = absolute(pageUrl, $(node).attr("src"));
    if (src && !embeds.has(src)) embeds.set(src, { server: "Cloud", url: src });
  });

  $("span[data-embed-id]").each((_, node) => {
    const raw = $(node).attr("data-embed-id") || "";
    const match = raw.match(BASE64_ID_RE);
    if (!match) return;
    try {
      const server = decodeBase64(match[1]);
      const url = decodeBase64(match[2]);
      const target = absolute(pageUrl, url);
      if (target && !embeds.has(target)) embeds.set(target, { server, url: target });
    } catch {
      /* ignore malformed base64 */
    }
  });

  return Array.from(embeds.values());
}

const DDN_HOST = "ddn.iqsmartgames.com";
const WORKER_FILE_URL_RE =
  /(?:const\s+fileurl|name="source_url"\s+value)\s*=\s*"([^"]+)"/;
const SID_RE = /sid\s*=\s*"([^"\\]+)"/;

// MultiDUB ("iqsmartgames") file page exposes a direct MP4 URL
// (`https://ddn.iqsmartgames.com/file/<id>` -> `const fileurl = "..."`).
async function resolveMultidub(
  embed: Embed,
  providerContext: ProviderContext,
  signal?: AbortSignal
): Promise<Stream | null> {
  try {
    // Extract the file id from the embed URL (`/embed/<id>`) or the page's `sid`.
    const pathId = (embed.url.match(/\/embed\/([^/?#]+)/i) || [])[1] || "";
    const html = await getHtml(embed.url, providerContext, embed.url, signal);
    const id = pathId || (html.match(SID_RE) || [])[1] || "";
    if (!id) return null;

    const page = await getHtml(
      `https://${DDN_HOST}/file/${encodeURIComponent(id)}`,
      providerContext,
      embed.url,
      signal
    );
    const match = page.match(WORKER_FILE_URL_RE);
    if (!match) return null;

    // The JS literal escapes slashes (`\/`) and HTML may encode `&` -> `&amp;`.
    const link = match[1]
      .replace(/\\\//g, "/")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"');

    return {
      server: embed.server,
      link,
      type: "mp4",
      quality: "Auto",
      // The Cloudflare worker serving the MP4 rejects requests without a
      // browser-like User-Agent (ExoPlayer's default UA gets a 403).
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
        Referer: "https://pro.iqsmartgames.com/",
        Accept: "*/*",
      },
    };
  } catch {
    return null;
  }
}

// Cloud players (abyssplayer / dubanime) decrypt the video in-browser and
// hand the final file URL to jwplayer. Vega's `openWebView` runs the page in a
// real WebView (solving any Cloudflare challenge itself) and returns the final
// rendered HTML (`OpenWebViewResult.data` = document.documentElement.outerHTML).
// We inject a script that waits for jwplayer's playlist and then stamps the
// resolved file URL into a marker element - which is present in the returned
// HTML - so no decryption logic is needed on our side.
const CLOUD_HOSTS = /abyssplayer\.com|dubanime\.me/i;

const WEBVIEW_HARVEST_JS = `(function(){
  var el = document.getElementById('__hc_media');
  if(el) return;
  var stamp = function(){
    try{
      var f = null;
      if(window.jwplayer){
        var p = jwplayer();
        var item = typeof p.getPlaylistItem === 'function' ? p.getPlaylistItem() : null;
        if(item){
          f = item.file || (item.sources && item.sources.length && item.sources[0].file);
        }
        if(!f){
          var pl = typeof p.getPlaylist === 'function' ? p.getPlaylist() : null;
          if(pl && pl.length && pl[0]){
            f = pl[0].file || (pl[0].sources && pl[0].sources.length && pl[0].sources[0].file);
          }
        }
        if(!f){
          var cfg = typeof p.getConfig === 'function' ? p.getConfig() : null;
          if(cfg){
            if(cfg.file) f = cfg.file;
            else if(cfg.sources && cfg.sources.length) f = cfg.sources[0].file;
            else if(cfg.playlist && cfg.playlist.length){
              f = cfg.playlist[0].file || (cfg.playlist[0].sources && cfg.playlist[0].sources.length && cfg.playlist[0].sources[0].file);
            }
          }
        }
      }
      // Last resort: any <video>/<source> already in the DOM.
      if(!f){
        var v = document.querySelector('video[src]');
        if(v) f = v.src;
        else {
          var s = document.querySelector('video source[src]');
          if(s) f = s.src;
        }
      }
      if(f && /^(https?:|blob:)/i.test(f)){
        var d = document.createElement('div');
        d.id = '__hc_media';
        d.style.display = 'none';
        d.setAttribute('data-hc-media', f);
        d.setAttribute('data-hc-ua', navigator.userAgent);
        d.setAttribute('data-hc-cookie', document.cookie || '');
        document.documentElement.appendChild(d);
        return true;
      }
    }catch(e){}
    return false;
  };
  var tries = 0;
  var t = setInterval(function(){
    if(stamp() || tries >= 40){ clearInterval(t); }
    tries++;
  }, 500);
  try { setTimeout(function(){ clearInterval(t); }, 30000); } catch(e){}
})();
`;

async function resolveCloudWebView(
  embed: Embed,
  providerContext: ProviderContext
): Promise<Stream | null> {
  const { openWebView } = providerContext;
  if (!openWebView || !CLOUD_HOSTS.test(embed.url)) return null;
  try {
    const result = await openWebView(embed.url, {
      force: true,
      timeoutMs: 25000,
      injectedJavaScript: WEBVIEW_HARVEST_JS,
    });
    if (!result || result.success === false) return null;

    let media: string | undefined;
    let ua = result.userAgent || "";
    let cookies = result.cookies || "";

    // `result.data` is the final rendered HTML (outerHTML). Our injected
    // script stamps the jwplayer-resolved file URL into a marker element
    // (`div#__hc_media[data-hc-media]`); parse it out of the HTML.
    const html = typeof result.data === "string" ? result.data : "";
    const markerMatch = html.match(/<div[^>]*id=["']__hc_media["'][^>]*>/);
    if (markerMatch) {
      const attrs = markerMatch[0];
      const urlMatch = attrs.match(/data-hc-media=["']([^"']+)["']/);
      if (urlMatch) media = urlMatch[1];
      const uaMatch = attrs.match(/data-hc-ua=["']([^"']*)["']/);
      if (uaMatch) ua = uaMatch[1];
      const cookieMatch = attrs.match(/data-hc-cookie=["']([^"']*)["']/);
      if (cookieMatch) cookies = cookieMatch[1];
    }
    if (!media) {
      // Fallback: scrape the returned HTML for a media URL.
      const m = html.match(/["']([^"']+\.(?:m3u8|mp4|mpd)(?:\?[^"']*)?)["']/i);
      if (m) media = m[1];
    }
    if (!media) return null;

    media = media.replace(/\\\//g, "/").replace(/&amp;/g, "&");
    const headers: Record<string, string> = {};
    if (ua) headers["User-Agent"] = ua;
    if (cookies) headers["Cookie"] = cookies;

    return {
      server: embed.server,
      link: media,
      type: /\.m3u8/i.test(media) ? "m3u8" : /\.mpd/i.test(media) ? "mpd" : "mp4",
      quality: "Auto",
      headers,
    };
  } catch {
    return null;
  }
}

// Try to resolve a direct .m3u8 / .mp4 / .mpd from the embed player page.
async function resolveMedia(
  embed: Embed,
  providerContext: ProviderContext,
  signal?: AbortSignal
): Promise<Stream | null> {
  if (/iqsmartgames\.com/i.test(embed.url)) {
    return resolveMultidub(embed, providerContext, signal);
  }

  // Cloud players need a real browser (WebView) to run their own decryption.
  const webView = await resolveCloudWebView(embed, providerContext);
  if (webView) return webView;

  try {
    const html = await getHtml(embed.url, providerContext, embed.url, signal);
    const matches = (html.match(MEDIA_RE) || [])
      .map((m) => absolute(embed.url, m))
      .filter(Boolean);

    // Prefer m3u8 / mpd over mp4, de-duplicate.
    const seen = new Set<string>();
    const targets: string[] = [];
    for (const t of matches) {
      if (seen.has(t)) continue;
      seen.add(t);
      targets.push(t);
    }

    if (!targets.length) return null;

    return {
      server: embed.server,
      link: targets[0],
      type: /\.m3u8(?:$|[?#])/i.test(targets[0])
        ? "m3u8"
        : /\.mpd(?:$|[?#])/i.test(targets[0])
          ? "mpd"
          : "mp4",
      quality: "Auto",
    };
  } catch {
    return null;
  }
}

export const getStream = async function ({ link, type, signal, providerContext, isDownload }: {
  link: string; type: string; signal?: AbortSignal; providerContext: ProviderContext; isDownload?: boolean;
}): Promise<Stream[]> {
  const url = /^https?:\/\//i.test(link)
    ? link
    : absolute(site.baseUrl, link) || site.baseUrl;
  const html = await getHtml(url, providerContext, site.baseUrl, signal);

  const embeds = collectEmbeds(html, url, providerContext);
  const streams: Stream[] = [];
  const seen = new Set<string>();

  // 1) Try to resolve a direct media file from each embed player.
  const resolved = await Promise.all(
    embeds.map((embed) => resolveMedia(embed, providerContext, signal))
  );
  for (const stream of resolved) {
    if (!stream) continue;
    if (seen.has(stream.link)) continue;
    seen.add(stream.link);
    streams.push(stream);
  }

  // 2) Fallback: only if NO direct media could be resolved do we offer the
  // embed iframes themselves. Mixing the two would make the app pick an
  // unplayable iframe over a working direct file.
  if (!streams.length) {
    for (const embed of embeds) {
      if (!/^https?:/i.test(embed.url)) continue;
      streams.push({
        server: embed.server,
        link: embed.url,
        type: "iframe",
        quality: "Auto",
      });
    }
  }

  // Download-optimised ordering: direct media first, iframe embeds last.
  const graded = streams.map((s, i) => ({
    s,
    score:
      s.type === "m3u8" ? 0 : s.type === "mp4" ? 1 : s.type === "mpd" ? 2 : 3 + i,
  }));
  graded.sort((a, b) => a.score - b.score);

  return graded.map((g) => g.s);
};
