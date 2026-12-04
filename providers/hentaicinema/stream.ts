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
  /(?:https?:)?\/\/[^\s"'\\)<>]+?\.(?:m3u8|mp4|mpd|webm)(?:\?[^\s"'\\)<>]*)?/gi;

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

// ===========================================================================
// Cloud ("abyss") player decryption (pure JS - the sandbox has no WebCrypto).
//
// The Cloud embed page embeds `const datas = "<base64>"`; decoding it yields
//   { slug, md5_id, user_id, media }
// The key is md5(`${user_id}:${slug}:${md5_id}`) and `media` is AES-256-CTR
// (zero IV) encrypted. Its plaintext is JSON whose `mp4.fristDatas[].url` are
// full MP4 files and `mp4.sources[].sub`/`size` give per-quality HLS proxies.
// ===========================================================================

const AES_SBOX = [
  99,124,119,123,242,107,111,197,48,1,103,43,254,215,171,118,202,130,201,125,
  250,89,71,240,173,212,162,175,156,164,114,192,183,253,147,38,54,63,247,204,
  52,165,229,241,113,216,49,21,4,199,35,195,24,150,5,154,7,18,128,226,235,39,
  178,117,9,131,44,26,27,110,90,160,82,59,214,179,41,227,47,132,83,209,0,237,
  32,252,177,91,106,203,190,57,74,76,88,207,208,239,170,251,67,77,51,133,69,
  249,2,127,80,60,159,168,81,163,64,143,146,157,56,245,188,182,218,33,16,255,
  243,210,205,12,19,236,95,151,68,23,196,167,126,61,100,93,25,115,96,129,79,
  220,34,42,144,136,70,238,184,20,222,94,11,219,224,50,58,10,73,6,36,92,194,
  211,172,98,145,149,228,121,231,200,55,109,141,213,78,169,108,86,244,234,101,
  122,174,8,186,120,37,46,28,166,180,198,232,221,116,31,75,189,139,138,112,62,
  181,102,72,3,246,14,97,53,87,185,134,193,29,158,225,248,152,17,105,217,142,
  148,155,30,135,233,206,85,40,223,140,161,137,13,191,230,66,104,65,153,45,15,
  176,84,187,22,
];
const AES_RCON = [1, 2, 4, 8, 16, 32, 64, 128, 27, 54, 108, 216, 171, 77];

const toBytes = (value: string): number[] => {
  const out: number[] = [];
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return out;
};

const fromBytes = (bytes: number[]): string => {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    const c = bytes[i];
    if (c < 0x80) out += String.fromCharCode(c);
    else if (c < 0xe0) out += String.fromCharCode(((c & 31) << 6) | (bytes[++i] & 63));
    else if (c < 0xf0)
      out += String.fromCharCode(
        ((c & 15) << 12) | ((bytes[++i] & 63) << 6) | (bytes[++i] & 63)
      );
    else {
      const cp =
        ((c & 7) << 18) |
        ((bytes[++i] & 63) << 12) |
        ((bytes[++i] & 63) << 6) |
        (bytes[++i] & 63);
      const v = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (v >> 10), 0xdc00 + (v & 1023));
    }
  }
  return out;
};

const md5Hex = (input: string): string => {
  const bytes = toBytes(input);
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const lo = bitLen >>> 0;
  const hi = Math.floor(bitLen / 4294967296) >>> 0;
  for (let i = 0; i < 4; i++) bytes.push((lo >>> (8 * i)) & 0xff);
  for (let i = 0; i < 4; i++) bytes.push((hi >>> (8 * i)) & 0xff);

  const words: number[] = [];
  for (let i = 0; i < bytes.length; i += 4)
    words.push(
      (bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24)) >>> 0
    );

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;
  const rotl = (x: number, c: number) => ((x << c) | (x >>> (32 - c))) >>> 0;
  const K = (i: number) => Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0;
  const shift = [
    7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
    5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
    4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
    6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21,
  ];
  for (let chunk = 0; chunk < words.length; chunk += 16) {
    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;
    for (let i = 0; i < 64; i++) {
      let f: number;
      let g: number;
      if (i < 16) {
        f = (b & c) | (~b & d);
        g = i;
      } else if (i < 32) {
        f = (d & b) | (~d & c);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = b ^ c ^ d;
        g = (3 * i + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        g = (7 * i) % 16;
      }
      const tmp = d;
      d = c;
      c = b;
      b = (b + rotl((a + f + K(i) + words[chunk + g]) >>> 0, shift[i])) >>> 0;
      a = tmp;
    }
    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }
  const hex = (x: number) => {
    let s = "";
    for (let i = 0; i < 4; i++) {
      const b = ((x >>> (8 * i)) & 0xff).toString(16);
      s += b.length === 1 ? "0" + b : b;
    }
    return s;
  };
  return hex(a0) + hex(b0) + hex(c0) + hex(d0);
};

const aesKeyExpansion = (key: number[]) => {
  const nk = key.length / 4;
  const nr = nk + 6;
  const w: number[][] = [];
  for (let i = 0; i < nk; i++)
    w.push([key[4 * i], key[4 * i + 1], key[4 * i + 2], key[4 * i + 3]]);
  for (let i = nk; i < 4 * (nr + 1); i++) {
    let t = w[i - 1].slice();
    if (i % nk === 0) {
      t = [t[1], t[2], t[3], t[0]].map((x) => AES_SBOX[x]);
      t[0] ^= AES_RCON[i / nk - 1];
    } else if (nk > 6 && i % nk === 4) {
      t = t.map((x) => AES_SBOX[x]);
    }
    w.push([
      w[i - nk][0] ^ t[0],
      w[i - nk][1] ^ t[1],
      w[i - nk][2] ^ t[2],
      w[i - nk][3] ^ t[3],
    ]);
  }
  return { w, nr };
};

const aesEncryptBlock = (input: number[], w: number[][], nr: number): number[] => {
  const s = input.slice();
  const mul2 = (x: number) => ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff;
  const mul3 = (x: number) => mul2(x) ^ x;
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) s[r + 4 * c] ^= w[c][r];
  for (let round = 1; round < nr; round++) {
    for (let i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]];
    const t = s.slice();
    for (let r = 0; r < 4; r++)
      for (let c = 0; c < 4; c++) s[r + 4 * c] = t[r + 4 * ((c + r) % 4)];
    for (let c = 0; c < 4; c++) {
      const a0 = s[4 * c];
      const a1 = s[4 * c + 1];
      const a2 = s[4 * c + 2];
      const a3 = s[4 * c + 3];
      s[4 * c] = mul2(a0) ^ mul3(a1) ^ a2 ^ a3;
      s[4 * c + 1] = a0 ^ mul2(a1) ^ mul3(a2) ^ a3;
      s[4 * c + 2] = a0 ^ a1 ^ mul2(a2) ^ mul3(a3);
      s[4 * c + 3] = mul3(a0) ^ a1 ^ a2 ^ mul2(a3);
    }
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) s[r + 4 * c] ^= w[round * 4 + c][r];
  }
  for (let i = 0; i < 16; i++) s[i] = AES_SBOX[s[i]];
  const t = s.slice();
  for (let r = 0; r < 4; r++)
    for (let c = 0; c < 4; c++) s[r + 4 * c] = t[r + 4 * ((c + r) % 4)];
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) s[r + 4 * c] ^= w[nr * 4 + c][r];
  return s;
};

// AES-256-CTR with the key's first 16 bytes as the initial counter.
const aes256Ctr = (data: number[], key: number[]): number[] => {
  const { w, nr } = aesKeyExpansion(key);
  const counter = key.slice(0, 16);
  const out: number[] = [];
  for (let off = 0; off < data.length; off += 16) {
    const stream = aesEncryptBlock(counter, w, nr);
    for (let i = 0; i < 16 && off + i < data.length; i++)
      out.push(data[off + i] ^ stream[i]);
    for (let i = 15; i >= 0; i--) {
      counter[i] = (counter[i] + 1) & 0xff;
      if (counter[i] !== 0) break;
    }
  }
  return out;
};

const DATAS_RE = /const\s+datas\s*=\s*"([^"]+)"/;

const BASE64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const encodeBase64 = (bytes: number[]): string => {
  let out = "";
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      BASE64_CHARS[(n >> 18) & 63] +
      BASE64_CHARS[(n >> 12) & 63] +
      BASE64_CHARS[(n >> 6) & 63] +
      BASE64_CHARS[n & 63];
  }
  const rem = bytes.length - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += BASE64_CHARS[(n >> 18) & 63] + BASE64_CHARS[(n >> 12) & 63];
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out +=
      BASE64_CHARS[(n >> 18) & 63] +
      BASE64_CHARS[(n >> 12) & 63] +
      BASE64_CHARS[(n >> 6) & 63];
  }
  return out;
};

// The abyss/Cloud player never serves a plain file: it streams 2 MiB chunks
// through `/sora/<size>/<token>`. The token double-base64-encodes the
// AES-256-CTR encryption of `/mp4/<md5_id>/<res_id>/<size>/2097152/0`, whose
// key is `MD5(<size as raw digit bytes>)` (digits become 0x00-0x09, not ASCII).
const cloudKeyFromSize = (size: number): string => {
  const sizeStr = String(size);
  let digitBytes = "";
  for (let i = 0; i < sizeStr.length; i++) {
    digitBytes += String.fromCharCode(sizeStr.charCodeAt(i) - 48);
  }
  return md5Hex(digitBytes);
};

const cloudSegmentUrl = (
  mp4: CloudMp4,
  base: string,
  source: CloudSource,
  index: number
): string | null => {
  const size = source.size;
  const resId = source.res_id;
  const sub = source.sub;
  if (!size || !resId || !sub) return null;
  const domains = mp4.domains || [];
  const suffix = (domains[0] || "").split(".").slice(1).join(".");
  const host = suffix || "sssrr.org";
  const path = "/mp4/" + base + "/" + resId + "/" + size + "/2097152/" + index;
  const keyHex = cloudKeyFromSize(size);
  const keyBytes: number[] = [];
  for (let i = 0; i < keyHex.length; i++) keyBytes.push(keyHex.charCodeAt(i));
  const cipher = aes256Ctr(toBytes(path), keyBytes);
  const token = encodeBase64(toBytes(encodeBase64(cipher)));
  return "https://" + sub + "." + host + "/sora/" + size + "/" + token;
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
const EMBED_HELPER_URL = "https://pro.iqsmartgames.com/embedhelper2.php";
const WORKER_FILE_URL_RE =
  /(?:const\s+fileurl|name="source_url"\s+value)\s*=\s*"([^"]+)"/;
const SID_RE = /sid\s*=\s*"([^"\\]+)"/;

const mediaHeaders = {
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  Referer: "https://pro.iqsmartgames.com/",
  Accept: "*/*",
};

// The abyss/Cloud CDN rejects requests without an abysscdn referer.
const cloudSegmentHeaders = {
  "User-Agent":
    "Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
  Referer: "https://abysscdn.com/",
  Origin: "https://abysscdn.com",
  Accept: "*/*",
};

const classifyMedia = (url: string): "" | "m3u8" | "mpd" | "mp4" => {
  if (/\.m3u8(?:$|[?#])/i.test(url)) return "m3u8";
  if (/\.mpd(?:$|[?#])/i.test(url)) return "mpd";
  if (/\.(?:mp4|webm)(?:$|[?#])/i.test(url)) return "mp4";
  return "";
};

// A quick HEAD sanity check so we never hand ExoPlayer an HTML challenge page
// (Cloudflare/anti-bot) as if it were a video. If HEAD is inconclusive we
// optimistically accept the link - the site's own sources are usually direct.
async function looksLikeMedia(
  url: string,
  providerContext: ProviderContext,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    const head = await providerContext.axios.head(url, {
      headers: mediaHeaders,
      timeout: 10000,
      signal,
    });
    const ct = String((head.headers || {})["content-type"] || "").toLowerCase();
    if (!ct) return true;
    if (ct.includes("text/html") || ct.includes("application/json")) return false;
    return true;
  } catch {
    return true;
  }
}

// MultiDUB ("iqsmartgames") Ã¢ÂÂ the site's own embed API returns the real
// source links (direct .mp4/.m3u8 or player pages that usually expose one).
// Falls back to the ddn file page's Cloudflare worker URL only if it passes a
// media HEAD check (that worker serves an HTML challenge to plain players).
async function resolveMultidub(
  embed: Embed,
  providerContext: ProviderContext,
  signal?: AbortSignal
): Promise<Stream | null> {
  // Extract the file id from the embed URL (`/embed/<id>`) or the page's `sid`.
  const pathId = (embed.url.match(/\/embed\/([^/?#]+)/i) || [])[1] || "";
  let html = "";
  try {
    html = await getHtml(embed.url, providerContext, embed.url, signal);
  } catch {
    /* continue with path id only */
  }
  const sid = pathId || (html.match(SID_RE) || [])[1] || "";
  if (!sid) return null;

  const streams: Stream[] = [];

  // 1) Site's own embed API (POST) Ã¢ÂÂ same call the player makes in the browser.
  try {
    const currentDomain = encodeURIComponent(
      '["hentaicinema.com","pro.iqsmartgames.com"]'
    );
    const body =
      "sid=" + encodeURIComponent(sid) + "&UserFavSite=&currentDomain=" + currentDomain;
    const resp = await providerContext.axios.post(EMBED_HELPER_URL, body, {
      headers: {
        ...providerContext.commonHeaders,
        ...mediaHeaders,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      timeout: 15000,
      signal,
    });

    const data = resp.data;
    if (data && typeof data === "object" && data.sources) {
      const sources = data.sources || {};
      let names: Record<string, string> = {};
      if (data.mresult) {
        try {
          names = JSON.parse(decodeBase64(String(data.mresult)));
        } catch {
          names = {};
        }
      }

      for (const key of Object.keys(sources)) {
        const entry = sources[key] || {};
        const link = entry.link || entry.url || entry.src || "";
        if (!link || !/^https?:/i.test(link)) continue;
        const display = names[key] || entry.name || key;

        const type = classifyMedia(link);
        if (type) {
          if (await looksLikeMedia(link, providerContext, signal)) {
            streams.push({
              server: display,
              link,
              type,
              quality: "Auto",
              headers: mediaHeaders,
            });
          }
        } else {
          // Source points at a player page Ã¢ÂÂ scrape a direct media URL from it.
          try {
            const page = await getHtml(link, providerContext, embed.url, signal);
            const found = page.match(MEDIA_RE);
            if (found) {
              const target = absolute(link, found[0]);
              if (target && classifyMedia(target)) {
                streams.push({
                  server: display,
                  link: target,
                  type: classifyMedia(target),
                  quality: "Auto",
                  headers: mediaHeaders,
                });
              }
            }
          } catch {
            /* source page unreachable */
          }
        }
      }
    }
  } catch {
    /* API call failed */
  }

  // 2) ddn file page worker MP4, but only when it really serves a video.
  try {
    const page = await getHtml(
      `https://${DDN_HOST}/file/${encodeURIComponent(sid)}`,
      providerContext,
      embed.url,
      signal
    );
    const match = page.match(WORKER_FILE_URL_RE);
    if (match) {
      const link = match[1]
        .replace(/\\\//g, "/")
        .replace(/&amp;/g, "&")
        .replace(/&quot;/g, '"');
      if (await looksLikeMedia(link, providerContext, signal)) {
        streams.push({
          server: embed.server,
          link,
          type: "mp4",
          quality: "Auto",
          headers: mediaHeaders,
        });
      }
    }
  } catch {
    /* file page unreachable */
  }

  return streams[0] || null;
}

// Cloud players (abyssplayer / dubanime) embed `const datas = "<base64>"`
// holding { slug, md5_id, user_id, media }. We decrypt `media` in pure JS and
// turn the decrypted `mp4` metadata into playable streams.
const CLOUD_HOSTS = /abyssplayer\.com|dubanime\.me|abyss\.to/i;

type CloudSource = {
  label?: string;
  size?: number;
  sub?: string;
  res_id?: number;
  codec?: string;
};
type CloudFirst = { url?: string; size?: number; res_id?: number; codec?: string };
type CloudMp4 = {
  sources?: CloudSource[];
  fristDatas?: CloudFirst[];
  domains?: string[];
  id?: string | number;
  md5_id?: number | string;
};

async function resolveCloud(
  embed: Embed,
  providerContext: ProviderContext,
  signal?: AbortSignal
): Promise<Stream[]> {
  if (!CLOUD_HOSTS.test(embed.url)) return [];

  let html: string;
  try {
    html = await getHtml(embed.url, providerContext, site.baseUrl, signal);
  } catch {
    return [];
  }

  const datasMatch = html.match(DATAS_RE);
  if (!datasMatch) return [];

  try {
    const decoded = decodeBase64(datasMatch[1]);
    const meta = JSON.parse(decoded) as {
      slug?: string;
      md5_id?: number;
      user_id?: number;
      media?: string;
    };
    if (!meta.media) return [];

    const keyHex = md5Hex(`${meta.user_id}:${meta.slug}:${meta.md5_id}`);
    // `JSON.parse` already resolved the string escapes, so `meta.media` holds
    // the raw ciphertext bytes (one per char) - do not unescape it again.
    const mediaRaw = meta.media;
    const mediaBytes: number[] = [];
    for (let i = 0; i < mediaRaw.length; i++) mediaBytes.push(mediaRaw.charCodeAt(i) & 0xff);
    const keyBytes: number[] = [];
    for (let i = 0; i < keyHex.length; i++) keyBytes.push(keyHex.charCodeAt(i));

    const plain = fromBytes(aes256Ctr(mediaBytes, keyBytes));
    const parsed = JSON.parse(plain) as { mp4?: CloudMp4 };
    const mp4 = parsed.mp4;
    if (!mp4) return [];

    // The `/mp4/<md5_id>/...` path uses the id from the outer `datas` blob.
    const base = String(meta.md5_id ?? mp4.md5_id ?? mp4.id ?? "");
    if (!base) return [];

    // The `fristDatas[].url` files are a Cloudflare-gated ad trap (they
    // return HTML, not video), so the only real media path is the chunked
    // `/sora/<size>/<token>` proxy the in-page player itself uses.
    const out: Stream[] = [];
    const sources = (mp4.sources || []).filter((s) => s && s.size && s.res_id && s.sub);
    // Prefer H.264 over AV1: many ExoPlayer builds cannot decode AV1.
    sources.sort((a, b) => (/av1/i.test(a.codec || "") ? 1 : 0) - (/av1/i.test(b.codec || "") ? 1 : 0));

    for (const source of sources) {
      const link = cloudSegmentUrl(mp4, base, source, 0);
      if (!link) continue;
      out.push({
        server: embed.server,
        link,
        type: "mp4",
        quality: source.label || "Auto",
        headers: cloudSegmentHeaders,
      });
    }

    return out;
  } catch {
    return [];
  }
}

// Try to resolve direct .m3u8 / .mp4 / .mpd streams from the embed player page.
async function resolveMedia(
  embed: Embed,
  providerContext: ProviderContext,
  signal?: AbortSignal
): Promise<Stream[]> {
  if (/iqsmartgames\.com/i.test(embed.url)) {
    const multi = await resolveMultidub(embed, providerContext, signal);
    return multi ? [multi] : [];
  }

  // Cloud (abyss/dubanime) self-decrypts in-browser; we decrypt it ourselves.
  if (CLOUD_HOSTS.test(embed.url)) {
    return resolveCloud(embed, providerContext, signal);
  }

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

    if (!targets.length) return [];

    return [
      {
        server: embed.server,
        link: targets[0],
        type: /\.m3u8(?:$|[?#])/i.test(targets[0])
          ? "m3u8"
          : /\.mpd(?:$|[?#])/i.test(targets[0])
            ? "mpd"
            : "mp4",
        quality: "Auto",
      },
    ];
  } catch {
    return [];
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

  // 1) Try to resolve direct media files from each embed player.
  const resolved = await Promise.all(
    embeds.map((embed) => resolveMedia(embed, providerContext, signal))
  );
  for (const group of resolved) {
    for (const stream of group) {
      if (!stream || !stream.link) continue;
      if (seen.has(stream.link)) continue;
      seen.add(stream.link);
      streams.push(stream);
    }
  }

  // 2) No iframe fallback: the app's player cannot play iframe URLs (they
  // produce ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED), so only resolved media
  // is ever returned. If nothing resolved, return an empty list.

  // Download-optimised ordering: direct media first, iframe embeds last.
  // For downloads a full MP4 beats a segment playlist; for streaming HLS is
  // usually the most tolerant format, so the two orders are inverted.
  const preferMp4 = Boolean(isDownload);
  const graded = streams.map((s, i) => ({
    s,
    score: preferMp4
      ? s.type === "mp4" ? 0 : s.type === "m3u8" ? 1 : s.type === "mpd" ? 2 : 3 + i
      : s.type === "m3u8" ? 0 : s.type === "mp4" ? 1 : s.type === "mpd" ? 2 : 3 + i,
  }));
  graded.sort((a, b) => a.score - b.score);

  return graded.map((g) => g.s);
};