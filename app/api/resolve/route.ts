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
  source: "graphql" | "embed" | "page" | "proxy" | "json" | "stories" | "ytdlp";
}

function getOptionalCookie(): string | undefined {
  const raw = process.env.INSTAGRAM_COOKIE?.trim();
  if (!raw) return undefined;
  // Allow pasting either a full cookie string ("sessionid=...; ds_user_id=...")
  // or just the raw sessionid value itself.
  if (!raw.includes("=")) {
    return `sessionid=${raw}`;
  }
  return raw;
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

function extractMetaContents(html: string, property: string): string[] {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const results: string[] = [];
  const patterns = [
    new RegExp(`<meta[^>]+(?:property|name)=["']${escaped}["'][^>]+content=["']([^"']+)["']`, "gi"),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["']${escaped}["']`, "gi"),
  ];
  for (const regex of patterns) {
    for (const m of html.matchAll(regex)) {
      if (m?.[1]) results.push(decodeHtmlEntities(m[1]));
    }
  }
  return Array.from(new Set(results));
}

function extractMetaContent(html: string, property: string): string | null {
  return extractMetaContents(html, property)[0] ?? null;
}

function pickBestCandidate(
  list: Array<Record<string, unknown>> | undefined
): { url: string; width?: number; height?: number } | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const valid = list.filter(
    (entry) => typeof entry?.url === "string" && isAllowedMediaUrl(entry.url)
  );
  if (valid.length === 0) return null;
  valid.sort(
    (a, b) =>
      (Number(b.width) || 0) * (Number(b.height) || 0) -
      (Number(a.width) || 0) * (Number(a.height) || 0)
  );
  const top = valid[0];
  return {
    url: String(top.url),
    width: typeof top.width === "number" ? top.width : undefined,
    height: typeof top.height === "number" ? top.height : undefined,
  };
}

function extractAllMediaFromHtml(html: string): { items: MediaItem[]; thumbnail: string | null } {
  const videos: MediaItem[] = [];
  const images: MediaItem[] = [];

  for (const ogVideo of [
    ...extractMetaContents(html, "og:video:secure_url"),
    ...extractMetaContents(html, "og:video"),
  ]) {
    if (isAllowedMediaUrl(ogVideo) && !ogVideo.endsWith(".m3u8")) {
      videos.push({ url: ogVideo, type: "video", label: "Video (MP4)" });
    }
  }

  for (const m of html.matchAll(/<video[^>]+src=["']([^"']+)["']/gi)) {
    const src = decodeHtmlEntities(m[1]);
    if (isAllowedMediaUrl(src)) {
      videos.push({ url: src, type: "video", label: "Video (MP4)" });
    }
  }

  for (const m of html.matchAll(
    /<source[^>]+src=["']([^"']+)["'][^>]*type=["']video\/[^"']+["']/gi
  )) {
    const src = decodeHtmlEntities(m[1]);
    if (isAllowedMediaUrl(src)) {
      videos.push({ url: src, type: "video", label: "Video (MP4)" });
    }
  }

  const videoJsonPatterns = [
    /"video_url":"((?:\\.|[^"\\])+)"/g,
    /\\"video_url\\":\\"((?:\\.|[^"\\])+)\\"/g,
    /"video_versions":\[\{[^}]*"url":"((?:\\.|[^"\\])+)"/g,
    /\\"video_versions\\":\[\{[^}]*\\"url\\":\\"((?:\\.|[^"\\])+)\\"/g,
  ];
  for (const pattern of videoJsonPatterns) {
    for (const m of html.matchAll(pattern)) {
      let decoded = decodeEscapedUrl(m[1]);
      if (decoded.includes("\\")) decoded = decodeEscapedUrl(decoded);
      if (isAllowedMediaUrl(decoded) && !decoded.endsWith(".m3u8")) {
        videos.push({ url: decoded, type: "video", label: "HD Video (MP4)" });
      }
    }
  }

  for (const ogImg of extractMetaContents(html, "og:image")) {
    if (isAllowedMediaUrl(ogImg)) {
      images.push({ url: ogImg, type: "image", label: "Photo (JPG)" });
    }
  }

  for (const m of html.matchAll(
    /<img[^>]+class=["'][^"']*EmbeddedMediaImage[^"']*["'][^>]+src=["']([^"']+)["']/gi
  )) {
    const src = decodeHtmlEntities(m[1]);
    if (isAllowedMediaUrl(src)) {
      images.push({ url: src, type: "image", label: "Photo (JPG)" });
    }
  }

  const dedupedVideos = dedupeMedia(videos);
  const dedupedImages = dedupeMedia(images);

  // If we have multiple videos or multiple images, return all of them cleanly
  if (dedupedVideos.length > 0 && dedupedImages.length <= 1) {
    const poster = dedupedImages[0]?.url ?? null;
    return {
      items: dedupedVideos.map((v, i) => ({
        ...v,
        label: dedupedVideos.length > 1 ? `Video ${i + 1}` : "HD Video (MP4)",
        thumbnail: poster ?? undefined,
      })),
      thumbnail: poster,
    };
  }

  const combined = dedupeMedia([...dedupedVideos, ...dedupedImages]);
  return {
    items: combined.map((item, idx) => ({
      ...item,
      label:
        combined.length > 1
          ? item.type === "video"
            ? `Video ${idx + 1}`
            : `Photo ${idx + 1}`
          : item.label,
    })),
    thumbnail: dedupedImages[0]?.url ?? null,
  };
}

/**
 * Extracts embedded carousel JSON (edge_sidecar_to_children) from embed/captioned HTML.
 */
function tryParseEmbeddedSidecarJson(html: string, shortcode: string): ExtractionCandidate | null {
  // Pattern 1: __additionalDataLoaded('extra', {...}) or gql_data inside script
  const gqlMarkers = [
    /"gql_data":(\{[\s\S]*?\})\s*,\s*"has_/,
    /"xdt_shortcode_media":(\{[\s\S]*?\})\s*[,}]/,
  ];

  // Better approach: find balanced JSON object starting after "shortcode_media":
  const keyPatterns = ['"shortcode_media":', '"xdt_shortcode_media":', '\\"shortcode_media\\":'];
  for (const key of keyPatterns) {
    const idx = html.indexOf(key);
    if (idx === -1) continue;

    let raw = html.slice(idx + key.length);
    const isEscaped = key.startsWith('\\"');
    if (isEscaped) {
      raw = raw.replace(/\\"/g, '"').replace(/\\\\/g, "\\");
    }

    if (!raw.startsWith("{")) continue;

    let depth = 0;
    let inString = false;
    let escape = false;
    let endIdx = -1;

    for (let i = 0; i < Math.min(raw.length, 400_000); i++) {
      const ch = raw[i];
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === '"') {
        inString = !inString;
        continue;
      }
      if (inString) continue;
      if (ch === "{") depth++;
      if (ch === "}") {
        depth--;
        if (depth === 0) {
          endIdx = i;
          break;
        }
      }
    }

    if (endIdx > 0) {
      try {
        const parsed = JSON.parse(raw.slice(0, endIdx + 1)) as Record<string, unknown>;
        const candidate = parseMediaObject(parsed, shortcode, "embed");
        if (candidate) return candidate;
      } catch {
        // Fallback to next marker
      }
    }
  }

  for (const marker of gqlMarkers) {
    const m = html.match(marker);
    if (!m?.[1]) continue;
    try {
      const obj = JSON.parse(m[1]) as Record<string, unknown>;
      const media = (obj.shortcode_media ?? obj.xdt_shortcode_media ?? obj) as Record<
        string,
        unknown
      >;
      const candidate = parseMediaObject(media, shortcode, "embed");
      if (candidate) return candidate;
    } catch {
      // ignore
    }
  }

  return null;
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
async function resolveShareUrl(
  shareUrl: string
): Promise<{ shortcode: string; normalizedUrl: string } | null> {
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

      const finalParsed = parseInstagramUrl(res.url);
      if (finalParsed?.shortcode && !finalParsed.needsRedirect) {
        return {
          shortcode: finalParsed.shortcode,
          normalizedUrl: finalParsed.normalizedUrl,
        };
      }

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
 * Parses GraphQL xdt_shortcode_media / shortcode_media / v1 media item into ALL slides cleanly.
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

  const title = (firstCaption || (author ? `Post by @${author}` : `Instagram ${shortcode}`))
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 220);

  const imageVersions = (media.image_versions2 as Record<string, unknown> | undefined)
    ?.candidates as Array<Record<string, unknown>> | undefined;
  const displayResources = Array.isArray(media.display_resources)
    ? (media.display_resources as Array<Record<string, unknown>>)
        .map((r) => ({
          url: r.src,
          width: r.config_width,
          height: r.config_height,
        }))
    : undefined;

  const bestRootImage =
    pickBestCandidate(imageVersions) ||
    pickBestCandidate(displayResources) ||
    (typeof media.display_url === "string" && isAllowedMediaUrl(media.display_url)
      ? { url: media.display_url }
      : typeof media.thumbnail_src === "string" && isAllowedMediaUrl(media.thumbnail_src)
        ? { url: media.thumbnail_src }
        : null);

  const thumbnail = bestRootImage?.url ?? null;

  // PRIORITY 1: Carousel / Sidecar posts — return EVERY single slide in order (1 best file per slide)
  const sidecarEdges = (media.edge_sidecar_to_children as Record<string, unknown> | undefined)
    ?.edges as Array<Record<string, unknown>> | undefined;

  if (sidecarEdges && sidecarEdges.length > 0) {
    const items: MediaItem[] = [];
    sidecarEdges.forEach((edge, idx) => {
      const node = edge.node as Record<string, unknown> | undefined;
      if (!node) return;
      const slideNum = idx + 1;

      const nodeImg =
        pickBestCandidate(
          (node.image_versions2 as Record<string, unknown> | undefined)?.candidates as
            | Array<Record<string, unknown>>
            | undefined
        ) ||
        pickBestCandidate(
          Array.isArray(node.display_resources)
            ? (node.display_resources as Array<Record<string, unknown>>).map((r) => ({
                url: r.src,
                width: r.config_width,
                height: r.config_height,
              }))
            : undefined
        ) ||
        (typeof node.display_url === "string" && isAllowedMediaUrl(node.display_url)
          ? { url: node.display_url }
          : null);

      const nodeVid =
        pickBestCandidate(
          Array.isArray(node.video_versions)
            ? (node.video_versions as Array<Record<string, unknown>>)
            : undefined
        ) ||
        (typeof node.video_url === "string" && isAllowedMediaUrl(node.video_url)
          ? { url: node.video_url }
          : null);

      if (nodeVid) {
        items.push({
          url: nodeVid.url,
          type: "video",
          label: `Slide ${slideNum} · Video`,
          width: nodeVid.width,
          height: nodeVid.height,
          thumbnail: nodeImg?.url,
        });
      } else if (nodeImg) {
        items.push({
          url: nodeImg.url,
          type: "image",
          label: `Slide ${slideNum} · Photo`,
          width: nodeImg.width,
          height: nodeImg.height,
          thumbnail: nodeImg.url,
        });
      }
    });

    const deduped = dedupeMedia(items);
    if (deduped.length > 0) {
      return {
        title,
        author,
        thumbnail: thumbnail ?? deduped[0].thumbnail ?? null,
        mediaItems: deduped,
        source,
      };
    }
  }

  const carousel = Array.isArray(media.carousel_media)
    ? (media.carousel_media as Array<Record<string, unknown>>)
    : [];

  if (carousel.length > 0) {
    const items: MediaItem[] = [];
    carousel.forEach((slide, idx) => {
      const slideNum = idx + 1;
      const slideVid = pickBestCandidate(
        Array.isArray(slide.video_versions)
          ? (slide.video_versions as Array<Record<string, unknown>>)
          : undefined
      );
      const slideImg = pickBestCandidate(
        (slide.image_versions2 as Record<string, unknown> | undefined)?.candidates as
          | Array<Record<string, unknown>>
          | undefined
      );

      if (slideVid) {
        items.push({
          url: slideVid.url,
          type: "video",
          label: `Slide ${slideNum} · Video`,
          width: slideVid.width,
          height: slideVid.height,
          thumbnail: slideImg?.url,
        });
      } else if (slideImg) {
        items.push({
          url: slideImg.url,
          type: "image",
          label: `Slide ${slideNum} · Photo`,
          width: slideImg.width,
          height: slideImg.height,
          thumbnail: slideImg.url,
        });
      }
    });

    const deduped = dedupeMedia(items);
    if (deduped.length > 0) {
      return {
        title,
        author,
        thumbnail: thumbnail ?? deduped[0].thumbnail ?? null,
        mediaItems: deduped,
        source,
      };
    }
  }

  // PRIORITY 2: Single video/reel — pick the best quality MP4
  const bestVid =
    pickBestCandidate(
      Array.isArray(media.video_versions)
        ? (media.video_versions as Array<Record<string, unknown>>)
        : undefined
    ) ||
    (typeof media.video_url === "string" && isAllowedMediaUrl(media.video_url)
      ? {
          url: media.video_url,
          width:
            typeof (media.dimensions as Record<string, unknown> | undefined)?.width === "number"
              ? ((media.dimensions as Record<string, unknown>).width as number)
              : undefined,
          height:
            typeof (media.dimensions as Record<string, unknown> | undefined)?.height === "number"
              ? ((media.dimensions as Record<string, unknown>).height as number)
              : undefined,
        }
      : null);

  if (bestVid) {
    return {
      title,
      author,
      thumbnail,
      mediaItems: [
        {
          url: bestVid.url,
          type: "video",
          label: bestVid.height ? `${bestVid.height}p MP4` : "HD Video (MP4)",
          width: bestVid.width,
          height: bestVid.height,
          thumbnail: thumbnail ?? undefined,
        },
      ],
      source,
    };
  }

  // PRIORITY 3: Single photo
  if (bestRootImage) {
    return {
      title,
      author,
      thumbnail: bestRootImage.url,
      mediaItems: [
        {
          url: bestRootImage.url,
          type: "image",
          label: "Photo (JPG)",
          width: bestRootImage.width,
          height: bestRootImage.height,
          thumbnail: bestRootImage.url,
        },
      ],
      source,
    };
  }

  return null;
}

/**
 * Strategy for Instagram Stories (requires INSTAGRAM_COOKIE for Meta's private stories API).
 */
async function tryStoriesExtraction(
  storyUsername: string | undefined,
  storyId: string | undefined,
  normalizedUrl: string
): Promise<ExtractionCandidate | null> {
  const cookie = getOptionalCookie();

  // If authenticated cookie is present, use Instagram's Web Reels Media API
  if (cookie && storyUsername && storyUsername !== "highlights") {
    try {
      const profileRes = await fetchWithTimeout(
        `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(storyUsername)}`,
        {
          headers: {
            "User-Agent": DESKTOP_UA,
            "X-IG-App-ID": IG_APP_IDS[1],
            Cookie: cookie,
            Accept: "application/json",
          },
        },
        8000
      );

      if (profileRes.ok) {
        const profileJson = (await profileRes.json()) as Record<string, unknown>;
        const userId = ((profileJson.data as Record<string, unknown> | undefined)?.user as
          | Record<string, unknown>
          | undefined)?.id;

        if (typeof userId === "string" || typeof userId === "number") {
          const storiesRes = await fetchWithTimeout(
            `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(String(userId))}`,
            {
              headers: {
                "User-Agent": DESKTOP_UA,
                "X-IG-App-ID": IG_APP_IDS[1],
                Cookie: cookie,
                Accept: "application/json",
              },
            },
            8000
          );

          if (storiesRes.ok) {
            const storiesJson = (await storiesRes.json()) as Record<string, unknown>;
            const reels = storiesJson.reels as Record<string, unknown> | undefined;
            const userReel = reels?.[String(userId)] as Record<string, unknown> | undefined;
            const rawItems = Array.isArray(userReel?.items)
              ? (userReel.items as Array<Record<string, unknown>>)
              : [];

            const targetItems = storyId
              ? rawItems.filter((it) => String(it.pk) === storyId || String(it.id).startsWith(storyId))
              : rawItems;
            const list = targetItems.length > 0 ? targetItems : rawItems;

            const mediaItems: MediaItem[] = [];
            list.forEach((it, idx) => {
              const vid = pickBestCandidate(
                Array.isArray(it.video_versions)
                  ? (it.video_versions as Array<Record<string, unknown>>)
                  : undefined
              );
              const img = pickBestCandidate(
                (it.image_versions2 as Record<string, unknown> | undefined)?.candidates as
                  | Array<Record<string, unknown>>
                  | undefined
              );
              if (vid) {
                mediaItems.push({
                  url: vid.url,
                  type: "video",
                  label: `Story ${idx + 1} · Video`,
                  width: vid.width,
                  height: vid.height,
                  thumbnail: img?.url,
                });
              } else if (img) {
                mediaItems.push({
                  url: img.url,
                  type: "image",
                  label: `Story ${idx + 1} · Photo`,
                  width: img.width,
                  height: img.height,
                  thumbnail: img.url,
                });
              }
            });

            if (mediaItems.length > 0) {
              return {
                title: `Stories by @${storyUsername}`,
                author: storyUsername,
                thumbnail: mediaItems[0].thumbnail ?? null,
                mediaItems: dedupeMedia(mediaItems),
                source: "stories",
              };
            }
          }
        }
      }
    } catch {
      // Fall through to yt-dlp
    }
  }

  // Try optional yt-dlp if installed locally
  return tryYtDlpExtraction(normalizedUrl, storyId || storyUsername || "story");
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
        Referer: `https://www.instagram.com/p/${shortcode}/`,
        "X-FB-Friendly-Name": "PolarisPostActionLoadPostQueryQuery",
        "X-CSRFToken": "RVDUooU5MYsBbS1CNN3CzVAuEP8oHB52",
        "X-IG-App-ID": IG_APP_IDS[0],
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
 * Strategy 2: Embed & Captioned HTML pages (with FULL carousel sidecar JSON extraction!).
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

      // First try parsing the full embedded carousel / post JSON object
      const richCandidate = tryParseEmbeddedSidecarJson(html, shortcode);
      if (richCandidate) return richCandidate;

      // Fallback: scrape all videos & images present in HTML
      const { items, thumbnail } = extractAllMediaFromHtml(html);

      let author: string | null = null;
      const authorMatch =
        html.match(/<span class=["']UsernameText["'][^>]*>([^<]+)<\/span>/i) ||
        html.match(/"username":"([A-Za-z0-9._]+)"/) ||
        html.match(/\\"username\\":\\"([A-Za-z0-9._]+)\\"/);
      if (authorMatch?.[1]) author = decodeHtmlEntities(authorMatch[1]).replace(/^@/, "");

      let title = author ? `Post by @${author}` : `Instagram ${shortcode}`;
      const captionMatch = html.match(/<div class=["']Caption["'][^>]*>([\s\S]*?)<\/div>/i);
      if (captionMatch?.[1]) {
        const stripped = decodeHtmlEntities(captionMatch[1].replace(/<[^>]+>/g, " "))
          .replace(/\s+/g, " ")
          .trim();
        if (stripped) title = stripped.slice(0, 220);
      }

      if (items.length > 0) {
        return { title, author, thumbnail, mediaItems: items, source: "embed" };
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
async function tryPageExtraction(
  shortcode: string,
  normalizedUrl: string
): Promise<ExtractionCandidate | null> {
  const cookie = getOptionalCookie();
  const urls = Array.from(
    new Set([
      normalizedUrl,
      `https://www.instagram.com/p/${shortcode}/`,
      `https://www.instagram.com/reel/${shortcode}/`,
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

        // Try structured JSON first so carousels stay complete
        const richCandidate = tryParseEmbeddedSidecarJson(html, shortcode);
        if (richCandidate) return { ...richCandidate, source: "page" };

        const { items, thumbnail } = extractAllMediaFromHtml(html);
        if (items.length === 0) continue;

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
          .slice(0, 220);

        return { title, author, thumbnail, mediaItems: items, source: "page" };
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
        const items = Array.isArray(json.items)
          ? (json.items as Array<Record<string, unknown>>)
          : [];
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
 * collecting ALL images and videos returned for carousels too.
 */
async function tryProxyEmbeds(shortcode: string): Promise<ExtractionCandidate | null> {
  const proxyUrls = [
    `https://www.kkinstagram.com/p/${shortcode}/`,
    `https://www.kkinstagram.com/reel/${shortcode}/`,
    `https://www.vxinstagram.com/p/${shortcode}/`,
    `https://www.instagramez.com/p/${shortcode}/`,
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

      const { items, thumbnail } = extractAllMediaFromHtml(html);
      if (items.length === 0) continue;

      const ogTitle = extractMetaContent(html, "og:title");
      const ogDesc = extractMetaContent(html, "og:description");

      const title = (ogDesc || ogTitle || `Instagram ${shortcode}`)
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 220);

      const author = ogTitle ? ogTitle.replace(/^@/, "").split(/\s+/)[0] : null;

      return { title, author, thumbnail, mediaItems: items, source: "proxy" };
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
      ["-j", "--no-warnings", normalizedUrl],
      { timeout: 15000, maxBuffer: 5 * 1024 * 1024 }
    );
    const lines = stdout
      .trim()
      .split("\n")
      .filter((l) => l.trim().startsWith("{"));
    if (lines.length === 0) return null;

    const mediaItems: MediaItem[] = [];
    let title = `Instagram ${shortcode}`;
    let author: string | null = null;
    let firstThumb: string | null = null;

    lines.forEach((line, idx) => {
      try {
        const info = JSON.parse(line) as Record<string, unknown>;
        if (idx === 0) {
          if (typeof info.title === "string" && info.title.trim()) {
            title = info.title.trim().slice(0, 220);
          }
          author =
            typeof info.uploader_id === "string"
              ? info.uploader_id
              : typeof info.uploader === "string"
                ? info.uploader
                : null;
          if (typeof info.thumbnail === "string" && isAllowedMediaUrl(info.thumbnail)) {
            firstThumb = info.thumbnail;
          }
        }
        const thumb =
          typeof info.thumbnail === "string" && isAllowedMediaUrl(info.thumbnail)
            ? info.thumbnail
            : undefined;
        if (typeof info.url === "string" && isAllowedMediaUrl(info.url)) {
          mediaItems.push({
            url: info.url,
            type: "video",
            label: lines.length > 1 ? `Slide ${idx + 1} · Video` : "HD Video (MP4)",
            width: typeof info.width === "number" ? info.width : undefined,
            height: typeof info.height === "number" ? info.height : undefined,
            thumbnail: thumb,
          });
        }
      } catch {
        // skip bad line
      }
    });

    const deduped = dedupeMedia(mediaItems);
    if (deduped.length === 0) return null;

    return { title, author, thumbnail: firstThumb, mediaItems: deduped, source: "ytdlp" };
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
          "Paste a valid Instagram link — Reel, Post/Carousel, Video, Story, or Share link.",
        code: "INVALID_URL",
      },
      { status: 400 }
    );
  }

  // Handle Instagram Stories explicitly
  if (parsed.kind === "story") {
    const storyResult = await tryStoriesExtraction(
      parsed.storyUsername,
      parsed.storyId,
      parsed.normalizedUrl
    );
    if (storyResult && storyResult.mediaItems.length > 0) {
      return NextResponse.json<ResolveResponse>({
        ok: true,
        shortcode: parsed.shortcode || parsed.storyUsername || "story",
        sourceUrl: parsed.normalizedUrl,
        title: storyResult.title,
        author: storyResult.author,
        thumbnail: storyResult.thumbnail,
        isVideo: storyResult.mediaItems.some((m) => m.type === "video"),
        mediaItems: storyResult.mediaItems,
        source: storyResult.source,
      });
    }

    return NextResponse.json<ResolveResponse>(
      {
        ok: false,
        error:
          "Instagram Stories require a logged-in session because Meta blocks anonymous Story fetches. Add your INSTAGRAM_COOKIE environment variable in Vercel to enable Story downloads.",
        code: "STORY_AUTH_REQUIRED",
      },
      { status: 403 }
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
            "Could not follow this Instagram share link. Open the post in your browser and copy the direct /reel/ or /p/ URL.",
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
    () => tryJsonEndpoint(shortcode),
    () => tryEmbedExtraction(shortcode),
    () => tryPageExtraction(shortcode, normalizedUrl),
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
          "Instagram blocked this request or the post is private. Try again in a moment, make sure it's public, or add an INSTAGRAM_COOKIE env var in Vercel for guaranteed access.",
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
