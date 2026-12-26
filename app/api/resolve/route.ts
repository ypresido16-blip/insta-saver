import { NextRequest, NextResponse } from "next/server";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  decodeEscapedUrl,
  decodeHtmlEntities,
  isAllowedMediaUrl,
  parseInstagramUrl,
  type MediaItem,
  type ResolveResponse,
} from "@/lib/instagram";

const execFileAsync = promisify(execFile);

const DESKTOP_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MOBILE_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const FB_BOT_UA = "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)";
const TWITTER_BOT_UA = "Twitterbot/1.0";

const IG_APP_IDS = ["1217981644879628", "936619743392459"];
const GRAPHQL_DOC_IDS = ["10015901848480474", "8845758582119845", "9510064595728286"];

interface ExtractionCandidate {
  title: string;
  author: string | null;
  thumbnail: string | null;
  mediaItems: MediaItem[];
  source: "graphql" | "embed" | "page" | "proxy" | "json" | "ytdlp";
}

function getOptionalCookie(): string | undefined {
  const cookie = process.env.INSTAGRAM_COOKIE?.trim();
  return cookie || undefined;
}

function dedupeMedia(items: MediaItem[]): MediaItem[] {
  const seen = new Set<string>();
  const out: MediaItem[] = [];
  for (const item of items) {
    if (!item.url || !isAllowedMediaUrl(item.url)) continue;
    const key = `${item.url.split("?")[0]}:${item.type}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
  }
  return out;
}

function extractMetaContent(html: string, property: string): string | null {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "i"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, "i"),
  ];
  for (const regex of patterns) {
    const m = html.match(regex);
    if (m?.[1]) return decodeHtmlEntities(m[1]);
  }
  return null;
}

function extractVideoUrlsFromHtml(html: string): MediaItem[] {
  const items: MediaItem[] = [];

  const ogVideo =
    extractMetaContent(html, "og:video:secure_url") || extractMetaContent(html, "og:video");
  if (ogVideo && isAllowedMediaUrl(ogVideo)) {
    items.push({ url: ogVideo, type: "video", label: "Video (MP4)" });
  }

  const videoTagMatches = html.matchAll(/<video[^>]+src=["']([^"']+)["']/gi);
  for (const m of videoTagMatches) {
    const src = decodeHtmlEntities(m[1]);
    if (isAllowedMediaUrl(src)) {
      items.push({ url: src, type: "video", label: "Video (MP4)" });
    }
  }

  const sourceTagMatches = html.matchAll(/<source[^>]+src=["']([^"']+)["'][^>]*type=["']video\/[^"']+["']/gi);
  for (const m of sourceTagMatches) {
    const src = decodeHtmlEntities(m[1]);
    if (isAllowedMediaUrl(src)) {
      items.push({ url: src, type: "video", label: "Video (MP4)" });
    }
  }

  const jsonPatterns = [
    /"video_url":"((?:\\.|[^"\\])+)"/g,
    /\\"video_url\\":\\"((?:\\.|[^"\\])+)\\"/g,
    /"video_versions":\[\{[^}]*"url":"((?:\\.|[^"\\])+)"/g,
    /\\"video_versions\\":\[\{[^}]*\\"url\\":\\"((?:\\.|[^"\\])+)\\"/g,
  ];
  for (const pattern of jsonPatterns) {
    for (const m of html.matchAll(pattern)) {
      let decoded = decodeEscapedUrl(m[1]);
      if (decoded.includes("\\")) decoded = decodeEscapedUrl(decoded);
      if (isAllowedMediaUrl(decoded) && !decoded.endsWith(".m3u8")) {
        items.push({ url: decoded, type: "video", label: "HD Video (MP4)" });
      }
    }
  }

  return dedupeMedia(items);
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit = {},
  timeoutMs = 9000
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Resolves Instagram mobile /share/... URLs to canonical /reel/<SHORTCODE>/ or /p/<SHORTCODE>/.
 */
async function resolveShareUrl(shareUrl: string): Promise<{ shortcode: string; normalizedUrl: string } | null> {
  const uas = [FB_BOT_UA, DESKTOP_UA, MOBILE_UA];

  for (const ua of uas) {
    try {
      const res = await fetchWithTimeout(
        shareUrl,
        {
          redirect: "follow",
          headers: {
            "User-Agent": ua,
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "en-US,en;q=0.9",
          },
        },
        8000
      );

      // 1. Check final URL after HTTP redirects
      const finalParsed = parseInstagramUrl(res.url);
      if (finalParsed?.shortcode) {
        return {
          shortcode: finalParsed.shortcode,
          normalizedUrl: finalParsed.normalizedUrl,
        };
      }

      // 2. Check canonical / og:url inside HTML body
      const html = await res.text();
      const canonical =
        extractMetaContent(html, "og:url") ||
        html.match(/<link[^>]+rel=["']canonical["'][^>]+href=["']([^"']+)["']/i)?.[1] ||
        html.match(/https?:\/\/(?:www\.)?instagram\.com\/(?:reel|reels|p|tv)\/[A-Za-z0-9_-]{5,32}/i)?.[0];

      if (canonical) {
        const parsed = parseInstagramUrl(decodeHtmlEntities(canonical));
        if (parsed?.shortcode) {
          return {
            shortcode: parsed.shortcode,
            normalizedUrl: parsed.normalizedUrl,
          };
        }
      }
    } catch {
      // Try next UA
    }
  }

  return null;
}

/**
 * Parses GraphQL xdt_shortcode_media payload into ExtractionCandidate.
 */
function parseMediaObject(
  media: Record<string, unknown>,
  shortcode: string,
  source: ExtractionCandidate["source"]
): ExtractionCandidate | null {
  const owner = media.owner as Record<string, unknown> | undefined;
  const user = media.user as Record<string, unknown> | undefined;
  const author =
    typeof owner?.username === "string"
      ? owner.username
      : typeof user?.username === "string"
        ? user.username
        : null;

  const captionEdges = (media.edge_media_to_caption as Record<string, unknown> | undefined)
    ?.edges as Array<Record<string, unknown>> | undefined;
  const captionObj = media.caption as Record<string, unknown> | undefined;
  const firstCaption =
    captionEdges?.[0]?.node &&
    typeof (captionEdges[0].node as Record<string, unknown>).text === "string"
      ? String((captionEdges[0].node as Record<string, unknown>).text)
      : typeof captionObj?.text === "string"
        ? captionObj.text
        : null;

  const title = (firstCaption || (author ? `Reel by @${author}` : `Instagram ${shortcode}`))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);

  const imageVersions = (media.image_versions2 as Record<string, unknown> | undefined)
    ?.candidates as Array<Record<string, unknown>> | undefined;

  const thumbnail =
    typeof media.display_url === "string" && isAllowedMediaUrl(media.display_url)
      ? media.display_url
      : typeof media.thumbnail_src === "string" && isAllowedMediaUrl(media.thumbnail_src)
        ? media.thumbnail_src
        : typeof imageVersions?.[0]?.url === "string" &&
            isAllowedMediaUrl(String(imageVersions[0].url))
          ? String(imageVersions[0].url)
          : null;

  const mediaItems: MediaItem[] = [];

  if (typeof media.video_url === "string" && isAllowedMediaUrl(media.video_url)) {
    const dims = media.dimensions as Record<string, unknown> | undefined;
    mediaItems.push({
      url: media.video_url,
      type: "video",
      label: "HD Video (MP4)",
      width: typeof dims?.width === "number" ? dims.width : undefined,
      height: typeof dims?.height === "number" ? dims.height : undefined,
    });
  }

  const videoVersions = Array.isArray(media.video_versions)
    ? (media.video_versions as Array<Record<string, unknown>>)
    : [];
  for (const v of videoVersions) {
    if (typeof v.url === "string" && isAllowedMediaUrl(v.url)) {
      const h = typeof v.height === "number" ? v.height : undefined;
      mediaItems.push({
        url: v.url,
        type: "video",
        label: h ? `${h}p MP4` : "HD Video (MP4)",
        width: typeof v.width === "number" ? v.width : undefined,
        height: h,
      });
    }
  }

  // Handle carousels (edge_sidecar_to_children & carousel_media)
  const sidecarEdges = (media.edge_sidecar_to_children as Record<string, unknown> | undefined)
    ?.edges as Array<Record<string, unknown>> | undefined;
  if (sidecarEdges && sidecarEdges.length > 0) {
    sidecarEdges.forEach((edge, idx) => {
      const node = edge.node as Record<string, unknown> | undefined;
      if (!node) return;
      if (typeof node.video_url === "string" && isAllowedMediaUrl(node.video_url)) {
        mediaItems.push({
          url: node.video_url,
          type: "video",
          label: `Clip ${idx + 1} (MP4)`,
        });
      } else if (typeof node.display_url === "string" && isAllowedMediaUrl(node.display_url)) {
        mediaItems.push({
          url: node.display_url,
          type: "image",
          label: `Slide ${idx + 1} (JPG)`,
        });
      }
    });
  }

  const carousel = Array.isArray(media.carousel_media)
    ? (media.carousel_media as Array<Record<string, unknown>>)
    : [];
  if (carousel.length > 0) {
    carousel.forEach((item, idx) => {
      const vList = Array.isArray(item.video_versions)
        ? (item.video_versions as Array<Record<string, unknown>>)
        : [];
      const iList = (item.image_versions2 as Record<string, unknown> | undefined)
        ?.candidates as Array<Record<string, unknown>> | undefined;
      if (typeof vList[0]?.url === "string" && isAllowedMediaUrl(vList[0].url)) {
        mediaItems.push({
          url: vList[0].url,
          type: "video",
          label: `Clip ${idx + 1} (MP4)`,
        });
      } else if (typeof iList?.[0]?.url === "string" && isAllowedMediaUrl(iList[0].url)) {
        mediaItems.push({
          url: iList[0].url,
          type: "image",
          label: `Slide ${idx + 1} (JPG)`,
        });
      }
    });
  }

  if (mediaItems.length === 0 && thumbnail) {
    mediaItems.push({ url: thumbnail, type: "image", label: "Photo (JPG)" });
  }

  const deduped = dedupeMedia(mediaItems);
  if (deduped.length === 0) return null;

  return { title, author, thumbnail, mediaItems: deduped, source };
}

/**
 * Strategy 1: Instagram Relay GraphQL POST (PolarisPostActionLoadPostQueryQuery).
 */
async function tryGraphqlPost(shortcode: string): Promise<ExtractionCandidate | null> {
  const cookie = getOptionalCookie();
  const endpoints = [
    "https://www.instagram.com/api/graphql",
    "https://www.instagram.com/graphql/query",
  ];

  const variables = JSON.stringify({
    shortcode,
    fetch_tagged_user_count: null,
    hoisted_comment_id: null,
    hoisted_reply_id: null,
  });

  for (const endpoint of endpoints) {
    for (const docId of GRAPHQL_DOC_IDS) {
      const appId = IG_APP_IDS[0];
      const body = new URLSearchParams({
        av: "0",
        __d: "www",
        __user: "0",
        __a: "1",
        __req: "3",
        __hs: "19624.HYP:instagram_web_pkg.2.1..0.0",
        dpr: "3",
        __ccg: "UNKNOWN",
        __rev: "1008824440",
        __s: "xf44ne:zhh75g:xr51e7",
        __hsi: "7282217488877343271",
        __comet_req: "7",
        lsd: "AVqbxe3J_YA",
        jazoest: "2957",
        fb_api_caller_class: "RelayModern",
        fb_api_req_friendly_name: "PolarisPostActionLoadPostQueryQuery",
        variables,
        server_timestamps: "true",
        doc_id: docId,
      });

      const headers: Record<string, string> = {
        Accept: "*/*",
        "Accept-Language": "en-US,en;q=0.9",
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: "https://www.instagram.com",
        Referer: `https://www.instagram.com/reel/${shortcode}/`,
        "X-FB-Friendly-Name": "PolarisPostActionLoadPostQueryQuery",
        "X-CSRFToken": "RVDUooU5MYsBbS1CNN3CzVAuEP8oHB52",
        "X-IG-App-ID": appId,
        "X-FB-LSD": "AVqbxe3J_YA",
        "X-ASBD-ID": "129477",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "same-origin",
        "User-Agent": MOBILE_UA,
      };
      if (cookie) headers.Cookie = cookie;

      try {
        const res = await fetchWithTimeout(endpoint, {
          method: "POST",
          headers,
          body: body.toString(),
        });
        if (!res.ok) continue;

        const text = await res.text();
        if (!text.startsWith("{")) continue;
        const json = JSON.parse(text) as Record<string, unknown>;
        const data = json?.data as Record<string, unknown> | undefined;
        const media = (data?.xdt_shortcode_media ?? data?.shortcode_media) as
          | Record<string, unknown>
          | undefined;
        if (!media) continue;

        const candidate = parseMediaObject(media, shortcode, "graphql");
        if (candidate) return candidate;
      } catch {
        // Continue to next doc_id/endpoint
      }
    }
  }

  return null;
}

/**
 * Strategy 2: Embed & Captioned HTML pages.
 */
async function tryEmbedExtraction(shortcode: string): Promise<ExtractionCandidate | null> {
  const cookie = getOptionalCookie();
  const embedUrls = [
    `https://www.instagram.com/p/${shortcode}/embed/captioned/`,
    `https://www.instagram.com/reel/${shortcode}/embed/`,
    `https://www.instagram.com/p/${shortcode}/embed/`,
  ];

  for (const embedUrl of embedUrls) {
    try {
      const headers: Record<string, string> = {
        "User-Agent": DESKTOP_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Sec-Fetch-Mode": "navigate",
      };
      if (cookie) headers.Cookie = cookie;

      const res = await fetchWithTimeout(embedUrl, { headers, redirect: "follow" });
      if (!res.ok) continue;
      const html = await res.text();
      if (!html || html.includes("EmbedIsBroken")) continue;

      const mediaItems = extractVideoUrlsFromHtml(html);

      let thumbnail: string | null = null;
      const imgTagMatch = html.match(
        /<img[^>]+class=["'][^"']*EmbeddedMediaImage[^"']*["'][^>]+src=["']([^"']+)["']/i
      );
      if (imgTagMatch?.[1]) {
        const c = decodeHtmlEntities(imgTagMatch[1]);
        if (isAllowedMediaUrl(c)) thumbnail = c;
      }
      if (!thumbnail) {
        const displayMatch =
          html.match(/"display_url":"((?:\\.|[^"\\])+)"/) ||
          html.match(/\\"display_url\\":\\"((?:\\.|[^"\\])+)\\"/);
        if (displayMatch?.[1]) {
          let decoded = decodeEscapedUrl(displayMatch[1]);
          if (decoded.includes("\\")) decoded = decodeEscapedUrl(decoded);
          if (isAllowedMediaUrl(decoded)) thumbnail = decoded;
        }
      }

      let author: string | null = null;
      const authorMatch =
        html.match(/<span class=["']UsernameText["'][^>]*>([^<]+)<\/span>/i) ||
        html.match(/"username":"([A-Za-z0-9._]+)"/) ||
        html.match(/\\"username\\":\\"([A-Za-z0-9._]+)\\"/);
      if (authorMatch?.[1]) author = decodeHtmlEntities(authorMatch[1]).replace(/^@/, "");

      let title = author ? `Reel by @${author}` : `Instagram ${shortcode}`;
      const captionMatch = html.match(/<div class=["']Caption["'][^>]*>([\s\S]*?)<\/div>/i);
      if (captionMatch?.[1]) {
        const stripped = decodeHtmlEntities(captionMatch[1].replace(/<[^>]+>/g, " "))
          .replace(/\s+/g, " ")
          .trim();
        if (stripped) title = stripped.slice(0, 140);
      }

      if (mediaItems.length === 0 && thumbnail) {
        const looksLikeVideo =
          html.includes("video_url") ||
          html.includes("EmbeddedMediaVideo") ||
          html.includes("WatchOnInstagram") ||
          html.includes("PlayButton");
        if (!looksLikeVideo) {
          mediaItems.push({ url: thumbnail, type: "image", label: "Photo (JPG)" });
        }
      }

      const deduped = dedupeMedia(mediaItems);
      if (deduped.length > 0) {
        return { title, author, thumbnail, mediaItems: deduped, source: "embed" };
      }
    } catch {
      // Continue
    }
  }

  return null;
}

/**
 * Strategy 3: Direct page fetch using link-preview crawler UAs (facebookexternalhit, Twitterbot) & mobile UA.
 */
async function tryPageExtraction(shortcode: string, normalizedUrl: string): Promise<ExtractionCandidate | null> {
  const cookie = getOptionalCookie();
  const urls = Array.from(
    new Set([
      normalizedUrl,
      `https://www.instagram.com/reel/${shortcode}/`,
      `https://www.instagram.com/p/${shortcode}/`,
    ])
  );
  const uas = [FB_BOT_UA, TWITTER_BOT_UA, MOBILE_UA];

  for (const targetUrl of urls) {
    for (const ua of uas) {
      try {
        const headers: Record<string, string> = {
          "User-Agent": ua,
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Accept-Language": "en-US,en;q=0.9",
        };
        if (cookie) headers.Cookie = cookie;

        const res = await fetchWithTimeout(targetUrl, { headers, redirect: "follow" }, 8000);
        if (!res.ok) continue;
        const html = await res.text();
        if (!html) continue;

        const mediaItems = extractVideoUrlsFromHtml(html);
        if (mediaItems.length === 0) continue;

        const ogImage = extractMetaContent(html, "og:image");
        const thumbnail = ogImage && isAllowedMediaUrl(ogImage) ? ogImage : null;
        const ogTitle = extractMetaContent(html, "og:title");
        const ogDesc = extractMetaContent(html, "og:description");

        let author: string | null = null;
        const titleAuthor = ogTitle?.match(/on Instagram:\s*"/i)
          ? ogTitle.split(/\s+on Instagram/i)[0].trim()
          : null;
        if (titleAuthor) {
          author = titleAuthor.replace(/^@/, "");
        } else {
          const handleMatch = (ogDesc || "").match(/@([A-Za-z0-9._]+)/);
          if (handleMatch?.[1]) author = handleMatch[1];
        }

        const title = (ogTitle || ogDesc || `Instagram ${shortcode}`)
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 140);

        return { title, author, thumbnail, mediaItems, source: "page" };
      } catch {
        // Continue
      }
    }
  }

  return null;
}

/**
 * Strategy 4: Legacy ?__a=1&__d=dis JSON endpoint.
 */
async function tryJsonEndpoint(shortcode: string): Promise<ExtractionCandidate | null> {
  const cookie = getOptionalCookie();
  const urls = [
    `https://www.instagram.com/p/${shortcode}/?__a=1&__d=dis`,
    `https://www.instagram.com/reel/${shortcode}/?__a=1&__d=dis`,
  ];

  for (const url of urls) {
    for (const appId of IG_APP_IDS) {
      try {
        const headers: Record<string, string> = {
          "User-Agent": MOBILE_UA,
          Accept: "application/json, text/plain, */*",
          "X-IG-App-ID": appId,
          "X-ASBD-ID": "129477",
        };
        if (cookie) headers.Cookie = cookie;

        const res = await fetchWithTimeout(url, { headers, redirect: "follow" }, 8000);
        if (!res.ok) continue;
        const text = await res.text();
        if (!text.startsWith("{")) continue;

        const json = JSON.parse(text) as Record<string, unknown>;
        const items = Array.isArray(json.items) ? (json.items as Array<Record<string, unknown>>) : [];
        const media =
          items[0] ||
          ((json.graphql as Record<string, unknown> | undefined)?.shortcode_media as
            | Record<string, unknown>
            | undefined);

        if (!media) continue;
        const candidate = parseMediaObject(media, shortcode, "json");
        if (candidate) return candidate;
      } catch {
        // Continue
      }
    }
  }

  return null;
}

/**
 * Strategy 5: Public embed-proxy fallbacks (kkinstagram, vxinstagram, instagramez)
 * for when Instagram blocks cloud/datacenter server IPs directly.
 */
async function tryProxyEmbeds(shortcode: string): Promise<ExtractionCandidate | null> {
  const proxyUrls = [
    `https://www.kkinstagram.com/reel/${shortcode}/`,
    `https://www.vxinstagram.com/reel/${shortcode}/`,
    `https://www.instagramez.com/reel/${shortcode}/`,
    `https://www.kkinstagram.com/p/${shortcode}/`,
  ];

  for (const proxyUrl of proxyUrls) {
    try {
      const res = await fetchWithTimeout(
        proxyUrl,
        {
          redirect: "follow",
          headers: {
            "User-Agent": "Discordbot/2.0; +https://discordapp.com",
            Accept: "text/html,application/xhtml+xml,*/*",
          },
        },
        7000
      );

      if (!res.ok) continue;

      const contentType = res.headers.get("content-type") || "";
      // Some proxies redirect directly to the MP4 stream
      if (contentType.startsWith("video/") && isAllowedMediaUrl(res.url)) {
        return {
          title: `Instagram ${shortcode}`,
          author: null,
          thumbnail: null,
          mediaItems: [{ url: res.url, type: "video", label: "Video (MP4)" }],
          source: "proxy",
        };
      }

      const html = await res.text();
      if (!html) continue;

      const mediaItems = extractVideoUrlsFromHtml(html);
      if (mediaItems.length === 0) continue;

      const ogImage = extractMetaContent(html, "og:image");
      const thumbnail = ogImage && isAllowedMediaUrl(ogImage) ? ogImage : null;
      const ogTitle = extractMetaContent(html, "og:title");
      const ogDesc = extractMetaContent(html, "og:description");

      const title = (ogDesc || ogTitle || `Instagram ${shortcode}`)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 140);

      const author = ogTitle ? ogTitle.replace(/^@/, "").split(/\s+/)[0] : null;

      return { title, author, thumbnail, mediaItems, source: "proxy" };
    } catch {
      // Continue
    }
  }

  return null;
}

/**
 * Strategy 6: Optional yt-dlp fallback when running locally on a host with yt-dlp installed.
 */
async function tryYtDlpExtraction(
  normalizedUrl: string,
  shortcode: string
): Promise<ExtractionCandidate | null> {
  try {
    const { stdout } = await execFileAsync(
      "yt-dlp",
      ["-j", "--no-playlist", "--no-warnings", normalizedUrl],
      { timeout: 15000, maxBuffer: 5 * 1024 * 1024 }
    );
    const info = JSON.parse(stdout.trim()) as Record<string, unknown>;
    const mediaItems: MediaItem[] = [];

    if (typeof info.url === "string" && isAllowedMediaUrl(info.url)) {
      mediaItems.push({
        url: info.url,
        type: "video",
        label: "Best Quality (MP4)",
        width: typeof info.width === "number" ? info.width : undefined,
        height: typeof info.height === "number" ? info.height : undefined,
      });
    }

    const formats = Array.isArray(info.formats)
      ? (info.formats as Array<Record<string, unknown>>)
      : [];
    const mp4Formats = formats
      .filter(
        (f) =>
          f.ext === "mp4" &&
          f.vcodec !== "none" &&
          f.acodec !== "none" &&
          typeof f.url === "string"
      )
      .sort((a, b) => (Number(b.height) || 0) - (Number(a.height) || 0));

    for (const fmt of mp4Formats.slice(0, 2)) {
      const url = String(fmt.url);
      if (!isAllowedMediaUrl(url)) continue;
      const height = typeof fmt.height === "number" ? fmt.height : undefined;
      mediaItems.push({
        url,
        type: "video",
        label: height ? `${height}p MP4` : "Video (MP4)",
        width: typeof fmt.width === "number" ? fmt.width : undefined,
        height,
      });
    }

    const deduped = dedupeMedia(mediaItems);
    if (deduped.length === 0) return null;

    const thumbnail =
      typeof info.thumbnail === "string" && isAllowedMediaUrl(info.thumbnail)
        ? info.thumbnail
        : null;
    const author =
      typeof info.uploader_id === "string"
        ? info.uploader_id
        : typeof info.uploader === "string"
          ? info.uploader
          : null;
    const title =
      typeof info.title === "string" && info.title.trim()
        ? info.title.trim().slice(0, 140)
        : `Instagram ${shortcode}`;

    return { title, author, thumbnail, mediaItems: deduped, source: "ytdlp" };
  } catch {
    return null;
  }
}

export async function POST(req: NextRequest) {
  let body: { url?: unknown };
  try {
    body = (await req.json()) as { url?: unknown };
  } catch {
    return NextResponse.json<ResolveResponse>(
      { ok: false, error: "Invalid request payload.", code: "INVALID_URL" },
      { status: 400 }
    );
  }

  const rawUrl = typeof body.url === "string" ? body.url : "";
  const parsed = parseInstagramUrl(rawUrl);

  if (!parsed) {
    return NextResponse.json<ResolveResponse>(
      {
        ok: false,
        error:
          "Please paste a full Instagram link (e.g. instagram.com/reel/... or a Share link).",
        code: "INVALID_URL",
      },
      { status: 400 }
    );
  }

  let shortcode = parsed.shortcode;
  let normalizedUrl = parsed.normalizedUrl;

  if (parsed.needsRedirect || !shortcode) {
    const resolved = await resolveShareUrl(parsed.normalizedUrl);
    if (!resolved) {
      return NextResponse.json<ResolveResponse>(
        {
          ok: false,
          error:
            "Could not follow this Instagram share link. Try opening the reel in your browser and copying the direct /reel/... URL.",
          code: "EXTRACTION_FAILED",
        },
        { status: 422 }
      );
    }
    shortcode = resolved.shortcode;
    normalizedUrl = resolved.normalizedUrl;
  }

  const strategies: Array<() => Promise<ExtractionCandidate | null>> = [
    () => tryGraphqlPost(shortcode),
    () => tryEmbedExtraction(shortcode),
    () => tryPageExtraction(shortcode, normalizedUrl),
    () => tryJsonEndpoint(shortcode),
    () => tryProxyEmbeds(shortcode),
    () => tryYtDlpExtraction(normalizedUrl, shortcode),
  ];

  let result: ExtractionCandidate | null = null;
  for (const strategy of strategies) {
    try {
      const candidate = await strategy();
      if (candidate && candidate.mediaItems.length > 0) {
        result = candidate;
        break;
      }
    } catch {
      // Continue to next strategy
    }
  }

  if (!result) {
    return NextResponse.json<ResolveResponse>(
      {
        ok: false,
        error:
          "Instagram blocked this request or the reel is private. Try again in a minute, verify the post is public, or add an optional INSTAGRAM_COOKIE env var in Vercel for guaranteed access.",
        code: "EXTRACTION_FAILED",
      },
      { status: 422 }
    );
  }

  const isVideo = result.mediaItems.some((item) => item.type === "video");

  return NextResponse.json<ResolveResponse>({
    ok: true,
    shortcode,
    sourceUrl: normalizedUrl,
    title: result.title,
    author: result.author,
    thumbnail: result.thumbnail,
    isVideo,
    mediaItems: result.mediaItems,
    source: result.source,
  });
}
