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
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";

const IG_APP_ID = "936619743392459";

interface ExtractionCandidate {
  title: string;
  author: string | null;
  thumbnail: string | null;
  mediaItems: MediaItem[];
  source: "embed" | "page" | "graphql" | "ytdlp";
}

function dedupeMedia(items: MediaItem[]): MediaItem[] {
  const seen = new Set<string>();
  const out: MediaItem[] = [];
  for (const item of items) {
    if (!item.url || !isAllowedMediaUrl(item.url)) continue;
    const key = item.url.split("?")[0] + ":" + item.type;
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

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 10000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...init,
      signal: controller.signal,
      redirect: "follow",
      cache: "no-store",
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Strategy 1: Instagram's public embed/captioned HTML endpoint.
 */
async function tryEmbedExtraction(shortcode: string): Promise<ExtractionCandidate | null> {
  const embedUrl = `https://www.instagram.com/p/${shortcode}/embed/captioned/`;
  const res = await fetchWithTimeout(embedUrl, {
    headers: {
      "User-Agent": DESKTOP_UA,
      Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      "Accept-Language": "en-US,en;q=0.9",
      "Sec-Fetch-Mode": "navigate",
    },
  });

  if (!res.ok) return null;
  const html = await res.text();
  if (!html || html.includes("EmbedIsBroken")) return null;

  const mediaItems: MediaItem[] = [];

  // Look for video_url inside embedded script JSON (often double-escaped)
  const videoUrlPatterns = [
    /"video_url":"((?:\\.|[^"\\])+)"/g,
    /\\"video_url\\":\\"((?:\\.|[^"\\])+)\\"/g,
  ];
  for (const pattern of videoUrlPatterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(html)) !== null) {
      let decoded = decodeEscapedUrl(match[1]);
      if (decoded.includes("\\")) decoded = decodeEscapedUrl(decoded);
      if (isAllowedMediaUrl(decoded)) {
        mediaItems.push({ url: decoded, type: "video", label: "Video (MP4)" });
      }
    }
  }

  // Also check <video src="..."> tag if present
  const videoTagMatch = html.match(/<video[^>]+src=["']([^"']+)["']/i);
  if (videoTagMatch?.[1]) {
    const src = decodeHtmlEntities(videoTagMatch[1]);
    if (isAllowedMediaUrl(src)) {
      mediaItems.push({ url: src, type: "video", label: "Video (MP4)" });
    }
  }

  // Extract thumbnail / display_url
  let thumbnail: string | null = null;
  const imgTagMatch = html.match(/<img[^>]+class=["'][^"']*EmbeddedMediaImage[^"']*["'][^>]+src=["']([^"']+)["']/i);
  if (imgTagMatch?.[1]) {
    const candidate = decodeHtmlEntities(imgTagMatch[1]);
    if (isAllowedMediaUrl(candidate)) thumbnail = candidate;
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

  // Extract author username
  let author: string | null = null;
  const authorMatch =
    html.match(/<span class=["']UsernameText["'][^>]*>([^<]+)<\/span>/i) ||
    html.match(/"username":"([A-Za-z0-9._]+)"/) ||
    html.match(/\\"username\\":\\"([A-Za-z0-9._]+)\\"/);
  if (authorMatch?.[1]) {
    author = decodeHtmlEntities(authorMatch[1]).replace(/^@/, "");
  }

  // Extract caption
  let title = author ? `Reel by @${author}` : `Instagram ${shortcode}`;
  const captionMatch = html.match(/<div class=["']Caption["'][^>]*>([\s\S]*?)<\/div>/i);
  if (captionMatch?.[1]) {
    const stripped = decodeHtmlEntities(captionMatch[1].replace(/<[^>]+>/g, " "))
      .replace(/\s+/g, " ")
      .trim();
    if (stripped.length > 0) {
      title = stripped.slice(0, 140);
    }
  }

  if (mediaItems.length === 0 && thumbnail) {
    // Embed didn't expose the video URL directly — only return if it's genuinely a photo or let fallback run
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
  if (deduped.length === 0) return null;

  return {
    title,
    author,
    thumbnail,
    mediaItems: deduped,
    source: "embed",
  };
}

/**
 * Strategy 2: Direct page fetch inspecting Open Graph meta tags & embedded JSON.
 */
async function tryPageExtraction(shortcode: string, normalizedUrl: string): Promise<ExtractionCandidate | null> {
  const urls = [normalizedUrl, `https://www.instagram.com/reel/${shortcode}/`, `https://www.instagram.com/p/${shortcode}/`];
  const uniqueUrls = Array.from(new Set(urls));

  for (const targetUrl of uniqueUrls) {
    const res = await fetchWithTimeout(targetUrl, {
      headers: {
        "User-Agent": MOBILE_UA,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Sec-Fetch-Site": "none",
        "Sec-Fetch-Mode": "navigate",
      },
    });

    if (!res.ok) continue;
    const html = await res.text();
    if (!html) continue;

    const mediaItems: MediaItem[] = [];

    const ogVideo =
      extractMetaContent(html, "og:video:secure_url") || extractMetaContent(html, "og:video");
    if (ogVideo && isAllowedMediaUrl(ogVideo)) {
      mediaItems.push({ url: ogVideo, type: "video", label: "Video (MP4)" });
    }

    const videoUrlMatches = html.matchAll(/"video_url":"((?:\\.|[^"\\])+)"/g);
    for (const m of videoUrlMatches) {
      const decoded = decodeEscapedUrl(m[1]);
      if (isAllowedMediaUrl(decoded)) {
        mediaItems.push({ url: decoded, type: "video", label: "Video (MP4)" });
      }
    }

    const baseUrlMatches = html.matchAll(/"video_versions":\[\{[^}]*"url":"((?:\\.|[^"\\])+)"/g);
    for (const m of baseUrlMatches) {
      const decoded = decodeEscapedUrl(m[1]);
      if (isAllowedMediaUrl(decoded)) {
        mediaItems.push({ url: decoded, type: "video", label: "HD Video (MP4)" });
      }
    }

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

    const title = (ogTitle || ogDesc || `Instagram ${shortcode}`).replace(/\s+/g, " ").trim().slice(0, 140);

    const deduped = dedupeMedia(mediaItems);
    if (deduped.length > 0) {
      return { title, author, thumbnail, mediaItems: deduped, source: "page" };
    }
  }

  return null;
}

/**
 * Strategy 3: Instagram web GraphQL endpoint for public media metadata.
 */
async function tryGraphqlExtraction(shortcode: string): Promise<ExtractionCandidate | null> {
  const variables = JSON.stringify({
    shortcode,
    fetch_comment_count: 0,
    fetch_related_profile_media_count: 0,
    parent_comment_count: 0,
    child_comment_count: 0,
    fetch_like_count: 0,
    fetch_tagged_user_count: 0,
    fetch_preview_comment_count: 0,
    has_threaded_comments: false,
    hoisted_comment_id: null,
    hoisted_reply_id: null,
  });

  const endpoint = `https://www.instagram.com/graphql/query/?doc_id=8845758582119845&variables=${encodeURIComponent(variables)}`;

  const res = await fetchWithTimeout(endpoint, {
    headers: {
      "User-Agent": DESKTOP_UA,
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "en-US,en;q=0.9",
      "X-IG-App-ID": IG_APP_ID,
      "X-ASBD-ID": "129477",
      Referer: `https://www.instagram.com/reel/${shortcode}/`,
    },
  });

  if (!res.ok) return null;

  let json: Record<string, unknown>;
  try {
    json = (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }

  const data = json?.data as Record<string, unknown> | undefined;
  const media = data?.xdt_shortcode_media as Record<string, unknown> | undefined;
  if (!media) return null;

  const owner = media.owner as Record<string, unknown> | undefined;
  const author = typeof owner?.username === "string" ? owner.username : null;

  const captionEdges = (
    (media.edge_media_to_caption as Record<string, unknown> | undefined)?.edges as Array<Record<string, unknown>> | undefined
  );
  const firstCaption =
    captionEdges?.[0]?.node && typeof (captionEdges[0].node as Record<string, unknown>).text === "string"
      ? String((captionEdges[0].node as Record<string, unknown>).text)
      : null;

  const title = (firstCaption || (author ? `Reel by @${author}` : `Instagram ${shortcode}`))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);

  const thumbnail =
    typeof media.display_url === "string" && isAllowedMediaUrl(media.display_url)
      ? media.display_url
      : typeof media.thumbnail_src === "string" && isAllowedMediaUrl(media.thumbnail_src)
        ? media.thumbnail_src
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

  // Handle sidecar (carousel) posts with multiple videos/images
  const sidecarEdges = (
    (media.edge_sidecar_to_children as Record<string, unknown> | undefined)?.edges as Array<Record<string, unknown>> | undefined
  );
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

  if (mediaItems.length === 0 && thumbnail) {
    mediaItems.push({ url: thumbnail, type: "image", label: "Photo (JPG)" });
  }

  const deduped = dedupeMedia(mediaItems);
  if (deduped.length === 0) return null;

  return { title, author, thumbnail, mediaItems: deduped, source: "graphql" };
}

/**
 * Strategy 4: Optional yt-dlp fallback when running on a host with yt-dlp installed.
 */
async function tryYtDlpExtraction(normalizedUrl: string, shortcode: string): Promise<ExtractionCandidate | null> {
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

    const formats = Array.isArray(info.formats) ? (info.formats as Array<Record<string, unknown>>) : [];
    const mp4Formats = formats
      .filter((f) => f.ext === "mp4" && f.vcodec !== "none" && f.acodec !== "none" && typeof f.url === "string")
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
      typeof info.thumbnail === "string" && isAllowedMediaUrl(info.thumbnail) ? info.thumbnail : null;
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
        error: "Paste a valid public Instagram link (reel, post, or video URL).",
        code: "INVALID_URL",
      },
      { status: 400 }
    );
  }

  const strategies: Array<() => Promise<ExtractionCandidate | null>> = [
    () => tryGraphqlExtraction(parsed.shortcode),
    () => tryEmbedExtraction(parsed.shortcode),
    () => tryPageExtraction(parsed.shortcode, parsed.normalizedUrl),
    () => tryYtDlpExtraction(parsed.normalizedUrl, parsed.shortcode),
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
          "Could not extract media from this link. Make sure the reel or video is public and try again in a moment.",
        code: "EXTRACTION_FAILED",
      },
      { status: 422 }
    );
  }

  const isVideo = result.mediaItems.some((item) => item.type === "video");

  return NextResponse.json<ResolveResponse>({
    ok: true,
    shortcode: parsed.shortcode,
    sourceUrl: parsed.normalizedUrl,
    title: result.title,
    author: result.author,
    thumbnail: result.thumbnail,
    isVideo,
    mediaItems: result.mediaItems,
    source: result.source,
  });
}
