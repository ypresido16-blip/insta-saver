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
  source: "embed" | "page" | "graphql" | "ytdlp";
}

export interface ResolveError {
  ok: false;
  error: string;
  code: "INVALID_URL" | "PRIVATE_OR_RESTRICTED" | "NOT_FOUND" | "RATE_LIMITED" | "EXTRACTION_FAILED";
}

export type ResolveResponse = ResolveSuccess | ResolveError;

const SHORTCODE_REGEX = /^[A-Za-z0-9_-]{5,32}$/;

const ALLOWED_IG_HOSTS = new Set([
  "instagram.com",
  "www.instagram.com",
  "m.instagram.com",
  "instagr.am",
  "www.instagr.am",
]);

const ALLOWED_CDN_SUFFIXES = [
  ".cdninstagram.com",
  ".fbcdn.net",
  ".instagram.com",
];

/**
 * Validates an Instagram reel/video/post URL and returns normalized info.
 */
export function parseInstagramUrl(rawInput: string): {
  shortcode: string;
  normalizedUrl: string;
  kind: "reel" | "p" | "tv" | "share";
} | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  let candidate = trimmed;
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

  // Matches /reel/ABC, /reels/ABC, /p/ABC, /tv/ABC, /username/reel/ABC, /username/p/ABC
  const segments = parsed.pathname.split("/").filter(Boolean);
  if (segments.length < 2) return null;

  const findSegment = (kinds: string[]) => {
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i].toLowerCase();
      if (kinds.includes(seg)) {
        const next = segments[i + 1];
        if (SHORTCODE_REGEX.test(next)) {
          return { seg, shortcode: next };
        }
      }
    }
    return null;
  };

  const match = findSegment(["reel", "reels", "p", "tv", "share"]);
  if (!match) return null;

  const kind =
    match.seg === "reels"
      ? "reel"
      : match.seg === "p" || match.seg === "tv" || match.seg === "share"
        ? match.seg
        : "reel";

  const canonicalPath = kind === "reel" ? `/reel/${match.shortcode}/` : `/${kind}/${match.shortcode}/`;

  return {
    shortcode: match.shortcode,
    normalizedUrl: `https://www.instagram.com${canonicalPath}`,
    kind,
  };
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
    // Handle JSON string escapes (\u0026, \/, \\)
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
