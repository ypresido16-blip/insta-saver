export interface MediaItem {
  url: string;
  type: "video" | "image";
  label: string;
  width?: number;
  height?: number;
}

export interface ResolveSuccess {
  ok: true;
  shortcode: string;
  sourceUrl: string;
  title: string;
  author: string | null;
  thumbnail: string | null;
  isVideo: boolean;
  mediaItems: MediaItem[];
  source: "graphql" | "embed" | "page" | "proxy" | "json" | "ytdlp";
}

export interface ResolveError {
  ok: false;
  error: string;
  code:
    | "INVALID_URL"
    | "PRIVATE_OR_RESTRICTED"
    | "NOT_FOUND"
    | "RATE_LIMITED"
    | "EXTRACTION_FAILED";
}

export type ResolveResponse = ResolveSuccess | ResolveError;

export interface ParsedInstagramUrl {
  shortcode: string | null;
  normalizedUrl: string;
  kind: "reel" | "p" | "tv" | "share";
  needsRedirect: boolean;
}

const SHORTCODE_REGEX = /^[A-Za-z0-9_-]{5,64}$/;

const ALLOWED_IG_HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
  "instagr.am",
  "www.instagr.am",
  "ddinstagram.com",
  "www.ddinstagram.com",
  "kkinstagram.com",
  "www.kkinstagram.com",
  "vxinstagram.com",
  "www.vxinstagram.com",
  "instagramez.com",
  "www.instagramez.com",
]);

const ALLOWED_CDN_SUFFIXES = [
  ".cdninstagram.com",
  ".fbcdn.net",
  ".instagram.com",
  ".kkinstagram.com",
  ".vxinstagram.com",
  ".ddinstagram.com",
  ".instagramez.com",
];

/**
 * Extracts the first Instagram URL found inside arbitrary pasted text.
 */
export function extractInstagramUrlFromText(rawInput: string): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return "";

  const urlMatch = trimmed.match(
    /(https?:\/\/)?(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\/[^\s"'<>]+/i
  );
  if (urlMatch?.[0]) {
    const found = urlMatch[0];
    return /^https?:\/\//i.test(found) ? found : `https://${found}`;
  }

  return trimmed;
}

/**
 * Validates an Instagram reel/video/post/share URL and returns normalized info.
 * Handles:
 * - /reel/SHORTCODE/
 * - /reels/SHORTCODE/
 * - /p/SHORTCODE/
 * - /tv/SHORTCODE/
 * - /username/reel/SHORTCODE/ or /username/p/SHORTCODE/
 * - /share/reel/TOKEN/, /share/p/TOKEN/, /share/video/TOKEN/, /share/TOKEN/
 */
export function parseInstagramUrl(rawInput: string): ParsedInstagramUrl | null {
  const extracted = extractInstagramUrlFromText(rawInput);
  if (!extracted) return null;

  let candidate = extracted;
  if (!/^https?:\/\//i.test(candidate)) {
    candidate = `https://${candidate}`;
  }

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_IG_HOSTS.has(host)) {
    return null;
  }

  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length === 0) return null;

  // Handle Instagram mobile share URLs:
  // /share/TOKEN or /share/reel/TOKEN or /share/p/TOKEN or /share/video/TOKEN
  const shareIdx = segments.findIndex((s) => s.toLowerCase() === "share");
  if (shareIdx !== -1 && segments.length > shareIdx + 1) {
    const cleanPath = `/${segments.slice(shareIdx).join("/")}/`;
    return {
      shortcode: null,
      normalizedUrl: `https://www.instagram.com${cleanPath}`,
      kind: "share",
      needsRedirect: true,
    };
  }

  // Handle /reel/ABC, /reels/ABC, /p/ABC, /tv/ABC, /username/reel/ABC, /username/p/ABC
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i].toLowerCase();
    if (seg === "reel" || seg === "reels" || seg === "p" || seg === "tv") {
      const next = segments[i + 1];
      if (SHORTCODE_REGEX.test(next)) {
        const kind = seg === "reels" ? "reel" : seg;
        const canonicalPath = `/${kind}/${next}/`;
        return {
          shortcode: next,
          normalizedUrl: `https://www.instagram.com${canonicalPath}`,
          kind,
          needsRedirect: false,
        };
      }
    }
  }

  return null;
}

/**
 * Ensures proxy target URLs only point to trusted Instagram / Meta CDN hosts over HTTPS.
 * Prevents SSRF / open-proxy abuse.
 */
export function isAllowedMediaUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    if (ALLOWED_IG_HOSTS.has(host)) return true;
    return ALLOWED_CDN_SUFFIXES.some((suffix) => host.endsWith(suffix));
  } catch {
    return false;
  }
}

/**
 * Builds a clean local proxy URL for previewing or downloading Instagram media.
 */
export function buildProxyUrl(
  remoteUrl: string,
  options: { filename: string; inline?: boolean }
): string {
  const params = new URLSearchParams({
    url: remoteUrl,
    filename: sanitizeFilename(options.filename),
  });
  if (options.inline) {
    params.set("inline", "1");
  }
  return `/api/download?${params.toString()}`;
}

export function sanitizeFilename(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80);
  return cleaned || "guru-insta-saver-media.mp4";
}

export function decodeEscapedUrl(raw: string): string {
  try {
    return JSON.parse(`"${raw.replace(/"/g, '\\"')}"`);
  } catch {
    return raw
      .replace(/\\u0026/g, "&")
      .replace(/\\u0025/g, "%")
      .replace(/\\u003d/g, "=")
      .replace(/\\u003D/g, "=")
      .replace(/\\\//g, "/")
      .replace(/&amp;/g, "&");
  }
}

export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(/&nbsp;/g, " ")
    .replace(/&#(\d+);/g, (_, num) => {
      const code = Number(num);
      return Number.isFinite(code) ? String.fromCodePoint(code) : _;
    });
}
