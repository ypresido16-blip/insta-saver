import { NextRequest, NextResponse } from "next/server";
import { isAllowedMediaUrl, sanitizeFilename } from "@/lib/instagram";

const DESKTOP_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/**
 * Proxies verified Instagram/Meta CDN media for:
 * - Direct attachment downloads (default) so the browser saves the file cleanly
 * - Inline preview playback (`?inline=1`) with Range header support
 */
export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const targetUrl = searchParams.get("url") || "";
  const rawFilename = searchParams.get("filename") || "guru-insta-saver-media.mp4";
  const inline = searchParams.get("inline") === "1";

  if (!targetUrl || !isAllowedMediaUrl(targetUrl)) {
    return NextResponse.json(
      { error: "Invalid or unsupported media host." },
      { status: 400 }
    );
  }

  const headers: HeadersInit = {
    "User-Agent": DESKTOP_UA,
    Referer: "https://www.instagram.com/",
    Accept: "*/*",
  };

  // Forward Range header so HTML5 video scrubbing works smoothly
  const range = req.headers.get("range");
  if (range) {
    headers.Range = range;
  }

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, {
      headers,
      redirect: "follow",
      cache: "no-store",
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to reach Instagram media CDN." },
      { status: 502 }
    );
  }

  if (!upstream.ok && upstream.status !== 206) {
    return NextResponse.json(
      { error: `Media CDN responded with status ${upstream.status}.` },
      { status: 502 }
    );
  }

  const filename = sanitizeFilename(rawFilename);
  const contentType = upstream.headers.get("content-type") || "application/octet-stream";

  const responseHeaders = new Headers();
  responseHeaders.set("Content-Type", contentType);
  responseHeaders.set("X-Content-Type-Options", "nosniff");
  responseHeaders.set(
    "Content-Disposition",
    inline ? `inline; filename="${filename}"` : `attachment; filename="${filename}"`
  );

  const contentLength = upstream.headers.get("content-length");
  if (contentLength) {
    responseHeaders.set("Content-Length", contentLength);
  }

  const contentRange = upstream.headers.get("content-range");
  if (contentRange) {
    responseHeaders.set("Content-Range", contentRange);
  }

  const acceptRanges = upstream.headers.get("accept-ranges");
  if (acceptRanges) {
    responseHeaders.set("Accept-Ranges", acceptRanges);
  } else {
    responseHeaders.set("Accept-Ranges", "bytes");
  }

  responseHeaders.set("Cache-Control", "private, max-age=300");

  return new NextResponse(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}
