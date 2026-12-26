"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  ClipboardPaste,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Maximize2,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import {
  buildProxyUrl,
  type MediaItem,
  type ResolveResponse,
  type ResolveSuccess,
} from "@/lib/instagram";

type InputMode = "reels" | "posts" | "stories";

interface HistoryEntry {
  shortcode: string;
  sourceUrl: string;
  title: string;
  author: string | null;
  isVideo: boolean;
  itemCount: number;
  savedAt: string;
}

const HISTORY_KEY = "guru-insta-saver-history-v1";
const MAX_HISTORY = 12;

const MODE_CONFIG: Record<
  InputMode,
  { label: string; placeholder: string; hint: string; icon: typeof Film }
> = {
  reels: {
    label: "Reels & Videos",
    placeholder: "https://www.instagram.com/reel/...",
    hint: "Supports Reels, Videos, IGTV, and mobile Share links.",
    icon: Film,
  },
  posts: {
    label: "Photos & Carousels",
    placeholder: "https://www.instagram.com/p/...",
    hint: "Automatically lists every photo & video inside multi-slide carousels.",
    icon: Layers,
  },
  stories: {
    label: "Stories",
    placeholder: "https://www.instagram.com/stories/username/...",
    hint: "Stories require INSTAGRAM_COOKIE set in Vercel Environment Variables.",
    icon: Sparkles,
  },
};

function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function summarizeMedia(items: MediaItem[]): string {
  const videos = items.filter((m) => m.type === "video").length;
  const photos = items.filter((m) => m.type === "image").length;
  const parts: string[] = [];
  if (videos > 0) parts.push(`${videos} ${videos === 1 ? "video" : "videos"}`);
  if (photos > 0) parts.push(`${photos} ${photos === 1 ? "photo" : "photos"}`);
  return parts.join(" · ") || `${items.length} item`;
}

export default function InstaSaverApp() {
  const [mode, setMode] = useState<InputMode>("reels");
  const [urlInput, setUrlInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<{ message: string; isWarning?: boolean } | null>(null);
  const [result, setResult] = useState<ResolveSuccess | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [downloadedIndices, setDownloadedIndices] = useState<Set<number>>(new Set());
  const [isDownloadingAll, setIsDownloadingAll] = useState(false);
  const [downloadAllProgress, setDownloadAllProgress] = useState<string | null>(null);
  const [copiedCaption, setCopiedCaption] = useState(false);
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const [lightboxItem, setLightboxItem] = useState<{ item: MediaItem; index: number } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const id = window.setTimeout(() => {
      try {
        const raw = localStorage.getItem(HISTORY_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as HistoryEntry[];
          if (Array.isArray(parsed)) {
            setHistory(parsed.slice(0, MAX_HISTORY));
          }
        }
      } catch {
        // Ignore storage read errors
      }
    }, 0);
    return () => window.clearTimeout(id);
  }, []);

  const persistHistory = (entries: HistoryEntry[]) => {
    setHistory(entries);
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(entries));
    } catch {
      // Ignore storage write errors
    }
  };

  const addHistoryEntry = (data: ResolveSuccess) => {
    const entry: HistoryEntry = {
      shortcode: data.shortcode,
      sourceUrl: data.sourceUrl,
      title: data.title,
      author: data.author,
      isVideo: data.isVideo,
      itemCount: data.mediaItems.length,
      savedAt: new Date().toISOString(),
    };
    const next = [entry, ...history.filter((item) => item.shortcode !== data.shortcode)].slice(
      0,
      MAX_HISTORY
    );
    persistHistory(next);
  };

  const resolveUrl = async (target: string) => {
    const cleaned = target.trim();
    if (!cleaned) {
      setError({ message: "Paste an Instagram link first." });
      inputRef.current?.focus();
      return;
    }

    setIsLoading(true);
    setError(null);
    setResult(null);
    setDownloadedIndices(new Set());
    setCaptionExpanded(false);
    setCopiedCaption(false);
    setLightboxItem(null);

    try {
      const res = await fetch("/api/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: cleaned }),
      });

      const data = (await res.json()) as ResolveResponse;

      if (!res.ok || !data.ok) {
        const isStoryAuth = !data.ok && data.code === "STORY_AUTH_REQUIRED";
        setError({
          message: !data.ok
            ? data.error
            : "Could not fetch media from this link. Make sure it is public and try again.",
          isWarning: isStoryAuth,
        });
        return;
      }

      setResult(data);
      addHistoryEntry(data);
    } catch {
      setError({
        message: "Network error while reaching the resolver. Check your connection and try again.",
      });
    } finally {
      setIsLoading(false);
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void resolveUrl(urlInput);
  };

  const handlePaste = async () => {
    setError(null);
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        const cleaned = text.trim();
        setUrlInput(cleaned);
        if (/\/stories\//i.test(cleaned)) setMode("stories");
        else if (/\/p\//i.test(cleaned)) setMode("posts");
        else if (/\/reel/i.test(cleaned)) setMode("reels");
        inputRef.current?.focus();
      }
    } catch {
      setError({
        message: "Clipboard access was blocked — paste manually using long-press or Ctrl/Cmd + V.",
      });
      inputRef.current?.focus();
    }
  };

  const handleClear = () => {
    setUrlInput("");
    setError(null);
    inputRef.current?.focus();
  };

  const handleReset = () => {
    setUrlInput("");
    setResult(null);
    setError(null);
    setDownloadedIndices(new Set());
    setLightboxItem(null);
    inputRef.current?.focus();
  };

  const buildItemFilename = (data: ResolveSuccess, item: MediaItem, index: number): string => {
    const ext = item.type === "video" ? "mp4" : "jpg";
    const suffix = data.mediaItems.length > 1 ? `-${String(index + 1).padStart(2, "0")}` : "";
    return `guru-insta-${data.shortcode}${suffix}.${ext}`;
  };

  const triggerDownload = (remoteUrl: string, filename: string, index: number) => {
    const proxyUrl = buildProxyUrl(remoteUrl, { filename, inline: false });
    const anchor = document.createElement("a");
    anchor.href = proxyUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    if (index >= 0) {
      setDownloadedIndices((prev) => {
        const next = new Set(prev);
        next.add(index);
        return next;
      });
    }
  };

  const handleDownloadAll = async () => {
    if (!result || isDownloadingAll) return;
    setIsDownloadingAll(true);
    const total = result.mediaItems.length;
    for (let i = 0; i < total; i++) {
      const item = result.mediaItems[i];
      const filename = buildItemFilename(result, item, i);
      setDownloadAllProgress(`Saving ${i + 1} of ${total}...`);
      triggerDownload(item.url, filename, i);
      // Small stagger so mobile browsers don't swallow simultaneous downloads
      if (i < total - 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 650));
      }
    }
    setDownloadAllProgress(`All ${total} saved`);
    window.setTimeout(() => {
      setIsDownloadingAll(false);
      setDownloadAllProgress(null);
    }, 1800);
  };

  const handleCopyCaption = async () => {
    if (!result?.title) return;
    try {
      await navigator.clipboard.writeText(result.title);
      setCopiedCaption(true);
      window.setTimeout(() => setCopiedCaption(false), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  const removeHistoryItem = (shortcode: string) => {
    persistHistory(history.filter((item) => item.shortcode !== shortcode));
  };

  const clearHistory = () => {
    persistHistory([]);
  };

  const isMulti = (result?.mediaItems.length ?? 0) > 1;
  const activeConfig = MODE_CONFIG[mode];

  return (
    <div className="min-h-screen flex flex-col">
      {/* Sticky Header */}
      <header className="sticky top-0 z-30 header-blur">
        <div className="w-full max-w-5xl mx-auto px-4 sm:px-8 h-16 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleReset}
            className="flex items-center gap-2.5 text-left group cursor-pointer focus:outline-none"
            aria-label="Guru Insta Saver home"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo.jpg"
              alt="Guru Insta Saver logo"
              width={36}
              height={36}
              className="w-9 h-9 rounded-[10px] object-cover border border-[var(--border)] transition-transform duration-150 group-hover:scale-[1.04]"
            />
            <div className="leading-tight">
              <span className="block text-[15px] font-semibold tracking-[-0.02em]">
                Guru Insta Saver
              </span>
              <span className="block text-[11px] text-[var(--ink-muted)]">
                Ad-free personal saver
              </span>
            </div>
          </button>

          <div className="flex items-center gap-2">
            {history.length > 0 && (
              <span className="hidden sm:inline-flex items-center gap-1.5 text-[12px] text-[var(--ink-muted)] px-2.5 py-1 rounded-full bg-[var(--surface-subtle)] border border-[var(--border)]">
                <Clock className="w-3 h-3" />
                {history.length} saved
              </span>
            )}
            <span className="text-[11px] font-medium px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
              Zero Ads
            </span>
          </div>
        </div>
      </header>

      {/* Main */}
      <main className="flex-1 w-full max-w-5xl mx-auto px-4 sm:px-8 pt-8 sm:pt-12 pb-16">
        {/* Hero */}
        <section className="text-center max-w-2xl mx-auto mb-7 sm:mb-8">
          <h1 className="text-[30px] sm:text-[44px] font-semibold tracking-[-0.035em] leading-[1.1] mb-3">
            Save every reel, photo &amp; carousel
          </h1>
          <p className="text-[14.5px] sm:text-[16px] text-[var(--ink-muted)] leading-relaxed max-w-lg mx-auto">
            Paste any Instagram link to list all photos and videos inside it — preview inline and
            save in full quality with zero ads.
          </p>
        </section>

        {/* Segmented Mode Tabs */}
        <div
          role="tablist"
          aria-label="Instagram link type"
          className="max-w-2xl mx-auto mb-3.5 p-1 rounded-xl bg-[var(--surface-subtle)] border border-[var(--border)] grid grid-cols-3 gap-1"
        >
          {(Object.keys(MODE_CONFIG) as InputMode[]).map((key) => {
            const cfg = MODE_CONFIG[key];
            const Icon = cfg.icon;
            const active = mode === key;
            return (
              <button
                key={key}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => {
                  setMode(key);
                  setError(null);
                  inputRef.current?.focus();
                }}
                className={`h-9 sm:h-10 px-2 rounded-lg text-[12px] sm:text-[13px] font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
                  active
                    ? "bg-[var(--surface)] text-[var(--ink)] shadow-sm border border-[var(--border)]"
                    : "text-[var(--ink-muted)] hover:text-[var(--ink)] border border-transparent"
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{cfg.label}</span>
              </button>
            );
          })}
        </div>

        {/* Input Form */}
        <section className="max-w-2xl mx-auto" aria-label="Instagram URL input">
          <form
            onSubmit={handleSubmit}
            className="panel-surface rounded-2xl p-2 sm:p-2.5 flex flex-col sm:flex-row gap-2"
          >
            <div className="relative flex-1 flex items-center">
              <input
                ref={inputRef}
                id="instagram-url-input"
                type="text"
                inputMode="url"
                autoComplete="off"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder={activeConfig.placeholder}
                value={urlInput}
                onChange={(e) => {
                  const val = e.target.value;
                  setUrlInput(val);
                  if (error) setError(null);
                  if (/\/stories\//i.test(val)) setMode("stories");
                  else if (/\/p\//i.test(val)) setMode("posts");
                  else if (/\/reel/i.test(val)) setMode("reels");
                }}
                className="w-full h-12 pl-3.5 pr-12 sm:pr-24 rounded-xl bg-[var(--surface-subtle)] border border-transparent text-[14.5px] sm:text-[15px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--border-strong)] focus:bg-[var(--surface)] transition-colors"
                aria-label="Instagram URL"
              />
              <div className="absolute right-1.5 flex items-center gap-1">
                {urlInput ? (
                  <button
                    type="button"
                    id="clear-url-btn"
                    onClick={handleClear}
                    className="h-9 w-9 sm:w-auto sm:px-2.5 rounded-lg text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface)] transition-colors flex items-center justify-center gap-1 cursor-pointer"
                    aria-label="Clear URL"
                  >
                    <X className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="hidden sm:inline">Clear</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    id="paste-url-btn"
                    onClick={() => void handlePaste()}
                    className="h-9 px-2.5 rounded-lg text-[12px] font-medium text-[var(--ink)] bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--border-strong)] transition-colors flex items-center justify-center gap-1.5 cursor-pointer shadow-sm"
                    aria-label="Paste from clipboard"
                  >
                    <ClipboardPaste className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Paste</span>
                  </button>
                )}
              </div>
            </div>

            <button
              id="fetch-media-btn"
              type="submit"
              disabled={isLoading}
              className="btn-primary h-12 px-6 rounded-xl text-[14px] font-semibold flex items-center justify-center gap-2 shrink-0 cursor-pointer"
            >
              {isLoading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Fetching...</span>
                </>
              ) : (
                <>
                  <ArrowDownToLine className="w-4 h-4" />
                  <span>Fetch Media</span>
                </>
              )}
            </button>
          </form>

          <p className="mt-2.5 text-center text-[12px] text-[var(--ink-muted)]">
            {activeConfig.hint}
          </p>

          {/* Error / Warning Alert */}
          {error && (
            <div
              id="error-banner"
              role="alert"
              className="mt-4 rounded-xl px-4 py-3.5 text-[13.5px] leading-snug flex items-start gap-2.5 animate-reveal"
              style={{
                background: error.isWarning ? "var(--warn-bg)" : "var(--danger-bg)",
                border: `1px solid ${error.isWarning ? "var(--warn-border)" : "var(--danger-border)"}`,
                color: error.isWarning ? "var(--warn-ink)" : "var(--danger-ink)",
              }}
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <p>{error.message}</p>
                {!error.isWarning && urlInput.trim() && (
                  <button
                    type="button"
                    onClick={() => void resolveUrl(urlInput)}
                    className="mt-2 inline-flex items-center gap-1.5 text-[12px] font-semibold underline underline-offset-2 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Try again
                  </button>
                )}
              </div>
            </div>
          )}
        </section>

        {/* Loading Shimmer Skeleton */}
        {isLoading && (
          <section className="mt-9 animate-reveal" aria-label="Loading media">
            <div className="panel-surface rounded-2xl p-5 sm:p-6">
              <div className="flex items-center justify-between gap-4 mb-5">
                <div className="space-y-2 flex-1">
                  <div className="skeleton h-4 w-36 rounded-md" />
                  <div className="skeleton h-3 w-64 max-w-full rounded-md" />
                </div>
                <div className="skeleton h-10 w-32 rounded-xl hidden sm:block" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                <div className="skeleton aspect-[4/5] rounded-xl" />
                <div className="skeleton aspect-[4/5] rounded-xl hidden sm:block" />
                <div className="skeleton aspect-[4/5] rounded-xl hidden lg:block" />
              </div>
            </div>
          </section>
        )}

        {/* Resolved Media Gallery */}
        {result && !isLoading && (
          <section
            id="result-panel"
            aria-label="Fetched media gallery"
            className="mt-9 animate-reveal"
          >
            {/* Gallery Header Bar */}
            <div className="panel-surface rounded-2xl p-4 sm:p-6 mb-5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2 mb-1.5">
                    <span className="text-[13px] font-semibold font-mono text-[var(--ink)]">
                      {result.author ? `@${result.author}` : result.shortcode}
                    </span>
                    <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[var(--surface-subtle)] border border-[var(--border)] text-[var(--ink-muted)]">
                      {summarizeMedia(result.mediaItems)}
                    </span>
                    <a
                      href={result.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink)] inline-flex items-center gap-1 transition-colors"
                    >
                      <span>Instagram</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  {/* Caption with expand & copy */}
                  <div className="flex items-start gap-2">
                    <p
                      className={`text-[13.5px] sm:text-[14px] text-[var(--ink-muted)] leading-relaxed ${
                        captionExpanded ? "" : "line-clamp-2"
                      }`}
                    >
                      {result.title}
                    </p>
                  </div>
                  <div className="flex items-center gap-3 mt-1.5">
                    {result.title.length > 90 && (
                      <button
                        type="button"
                        onClick={() => setCaptionExpanded((prev) => !prev)}
                        className="text-[12px] font-medium text-[var(--ink)] hover:underline cursor-pointer"
                      >
                        {captionExpanded ? "Show less" : "Show more"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopyCaption()}
                      className="text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink)] inline-flex items-center gap-1 transition-colors cursor-pointer"
                    >
                      {copiedCaption ? (
                        <>
                          <Check className="w-3 h-3 text-[var(--success)]" />
                          <span>Copied</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>Copy caption</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Primary Actions */}
                <div className="flex flex-row sm:flex-col gap-2 shrink-0">
                  {isMulti ? (
                    <button
                      id="download-all-btn"
                      type="button"
                      disabled={isDownloadingAll}
                      onClick={() => void handleDownloadAll()}
                      className="btn-primary flex-1 sm:flex-none h-11 px-5 rounded-xl text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      {isDownloadingAll ? (
                        <>
                          <Loader2 className="w-4 h-4 animate-spin" />
                          <span>{downloadAllProgress}</span>
                        </>
                      ) : (
                        <>
                          <Download className="w-4 h-4" />
                          <span>Download All ({result.mediaItems.length})</span>
                        </>
                      )}
                    </button>
                  ) : (
                    <button
                      id="download-single-btn"
                      type="button"
                      onClick={() => {
                        const first = result.mediaItems[0];
                        triggerDownload(first.url, buildItemFilename(result, first, 0), 0);
                      }}
                      className="btn-primary flex-1 sm:flex-none h-11 px-5 rounded-xl text-[13.5px] font-semibold flex items-center justify-center gap-2 cursor-pointer whitespace-nowrap"
                    >
                      {downloadedIndices.has(0) ? (
                        <>
                          <Check className="w-4 h-4" />
                          <span>Saved</span>
                        </>
                      ) : (
                        <>
                          <ArrowDownToLine className="w-4 h-4" />
                          <span>
                            Download {result.mediaItems[0].type === "video" ? "MP4" : "JPG"}
                          </span>
                        </>
                      )}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleReset}
                    className="btn-secondary h-11 sm:h-9 px-4 rounded-xl text-[12.5px] font-medium flex items-center justify-center gap-1.5 cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>New link</span>
                  </button>
                </div>
              </div>
            </div>

            {/* ALL Media Items Grid */}
            <div
              className={
                isMulti
                  ? "grid grid-cols-2 lg:grid-cols-3 gap-3 sm:gap-4"
                  : "max-w-md mx-auto"
              }
            >
              {result.mediaItems.map((item, idx) => {
                const filename = buildItemFilename(result, item, idx);
                const isDownloaded = downloadedIndices.has(idx);
                const inlineUrl = buildProxyUrl(item.url, { filename, inline: true });
                const posterUrl =
                  item.thumbnail || result.thumbnail
                    ? buildProxyUrl((item.thumbnail || result.thumbnail) as string, {
                        filename: `guru-insta-${result.shortcode}-thumb-${idx + 1}.jpg`,
                        inline: true,
                      })
                    : undefined;

                return (
                  <article
                    key={`${item.url}-${idx}`}
                    className="card-surface rounded-2xl overflow-hidden flex flex-col"
                  >
                    {/* Preview Area */}
                    <div
                      className={`relative bg-[#0a0a09] overflow-hidden ${
                        isMulti ? "aspect-[4/5]" : "aspect-[9/16] max-h-[540px] w-full"
                      }`}
                    >
                      {item.type === "video" ? (
                        <video
                          controls
                          playsInline
                          preload="metadata"
                          poster={posterUrl}
                          src={inlineUrl}
                          className="w-full h-full object-contain"
                        />
                      ) : (
                        /* eslint-disable-next-line @next/next/no-img-element */
                        <img
                          src={inlineUrl}
                          alt={`${result.title} — item ${idx + 1}`}
                          loading="lazy"
                          onClick={() => setLightboxItem({ item, index: idx })}
                          className="w-full h-full object-cover cursor-zoom-in transition-transform duration-300 hover:scale-[1.03]"
                        />
                      )}

                      {/* Top Badges */}
                      <div className="pointer-events-none absolute top-2.5 left-2.5 right-2.5 flex items-center justify-between gap-2">
                        <span className="px-2 py-0.5 rounded-md text-[10.5px] font-mono font-semibold bg-black/70 text-white backdrop-blur-sm">
                          {String(idx + 1).padStart(2, "0")}
                        </span>
                        <span className="px-2 py-0.5 rounded-md text-[10.5px] font-semibold uppercase tracking-wide bg-black/70 text-white backdrop-blur-sm inline-flex items-center gap-1">
                          {item.type === "video" ? (
                            <Film className="w-2.5 h-2.5" />
                          ) : (
                            <ImageIcon className="w-2.5 h-2.5" />
                          )}
                          {item.type === "video" ? "MP4" : "JPG"}
                        </span>
                      </div>

                      {item.type === "image" && (
                        <button
                          type="button"
                          onClick={() => setLightboxItem({ item, index: idx })}
                          aria-label={`Preview slide ${idx + 1}`}
                          className="absolute bottom-2.5 right-2.5 w-8 h-8 rounded-lg bg-black/65 text-white flex items-center justify-center backdrop-blur-sm hover:bg-black/85 transition-colors cursor-pointer"
                        >
                          <Maximize2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>

                    {/* Per-Item Download Bar */}
                    <div className="p-2.5 sm:p-3 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[12.5px] font-semibold truncate">{item.label}</p>
                        {item.width && item.height ? (
                          <p className="text-[11px] font-mono text-[var(--ink-muted)]">
                            {item.width}×{item.height}
                          </p>
                        ) : (
                          <p className="text-[11px] text-[var(--ink-muted)]">Full quality</p>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => triggerDownload(item.url, filename, idx)}
                        className={`h-9 px-3 rounded-lg text-[12px] font-semibold inline-flex items-center gap-1.5 shrink-0 cursor-pointer transition-colors ${
                          isDownloaded
                            ? "bg-[var(--surface-subtle)] text-[var(--success)] border border-[var(--border)]"
                            : "btn-primary"
                        }`}
                        aria-label={`Download item ${idx + 1}`}
                      >
                        {isDownloaded ? (
                          <>
                            <Check className="w-3.5 h-3.5" />
                            <span>Saved</span>
                          </>
                        ) : (
                          <>
                            <ArrowDownToLine className="w-3.5 h-3.5" />
                            <span>Save</span>
                          </>
                        )}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>

            {/* Optional cover image button for single reels */}
            {!isMulti && result.thumbnail && result.mediaItems[0]?.type === "video" && (
              <div className="max-w-md mx-auto mt-3">
                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      result.thumbnail as string,
                      `guru-insta-${result.shortcode}-cover.jpg`,
                      -1
                    )
                  }
                  className="btn-secondary w-full h-10 rounded-xl text-[13px] font-medium flex items-center justify-center gap-2 cursor-pointer"
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  <span>Save Reel Cover Image (JPG)</span>
                </button>
              </div>
            )}
          </section>
        )}

        {/* Recent Saves */}
        {history.length > 0 && (
          <section className="max-w-2xl mx-auto mt-12" aria-label="Recent saves">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-[13.5px] font-semibold tracking-[-0.01em] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[var(--ink-muted)]" />
                <span>Recent Saves</span>
              </h2>
              <button
                type="button"
                onClick={clearHistory}
                className="text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink)] transition-colors cursor-pointer"
              >
                Clear all
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {history.map((item) => (
                <div
                  key={item.shortcode}
                  className="card-surface rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setUrlInput(item.sourceUrl);
                      void resolveUrl(item.sourceUrl);
                    }}
                    className="flex-1 min-w-0 text-left flex items-center gap-2.5 cursor-pointer"
                  >
                    <div className="w-9 h-9 rounded-lg bg-[var(--surface-subtle)] border border-[var(--border)] flex items-center justify-center shrink-0 text-[var(--ink-muted)]">
                      {item.itemCount > 1 ? (
                        <Layers className="w-4 h-4" />
                      ) : item.isVideo ? (
                        <Film className="w-4 h-4" />
                      ) : (
                        <ImageIcon className="w-4 h-4" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-[13px] font-medium truncate text-[var(--ink)]">
                        {item.title}
                      </p>
                      <p className="text-[11px] text-[var(--ink-muted)] font-mono truncate">
                        {item.author ? `@${item.author}` : item.shortcode}
                        {item.itemCount > 1 ? ` · ${item.itemCount} items` : ""} ·{" "}
                        {formatRelativeTime(item.savedAt)}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => removeHistoryItem(item.shortcode)}
                    className="p-1.5 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-subtle)] transition-colors shrink-0 cursor-pointer"
                    aria-label={`Remove ${item.shortcode}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Clean 3-step guide when idle */}
        {!result && !isLoading && (
          <section className="max-w-2xl mx-auto mt-12 pt-8 border-t border-[var(--border)] grid grid-cols-1 sm:grid-cols-3 gap-5">
            <div className="flex sm:flex-col gap-3 sm:gap-1.5">
              <span className="text-[11px] font-mono font-semibold w-6 h-6 rounded-md bg-[var(--surface-subtle)] border border-[var(--border)] flex items-center justify-center shrink-0 text-[var(--ink-muted)]">
                1
              </span>
              <div>
                <h3 className="text-[13.5px] font-semibold">Copy any IG link</h3>
                <p className="text-[12.5px] text-[var(--ink-muted)] leading-relaxed mt-0.5">
                  Reels, single videos, multi-slide carousels, or Share links.
                </p>
              </div>
            </div>
            <div className="flex sm:flex-col gap-3 sm:gap-1.5">
              <span className="text-[11px] font-mono font-semibold w-6 h-6 rounded-md bg-[var(--surface-subtle)] border border-[var(--border)] flex items-center justify-center shrink-0 text-[var(--ink-muted)]">
                2
              </span>
              <div>
                <h3 className="text-[13.5px] font-semibold">Inspect every slide</h3>
                <p className="text-[12.5px] text-[var(--ink-muted)] leading-relaxed mt-0.5">
                  All photos and videos from the post load together in a gallery grid.
                </p>
              </div>
            </div>
            <div className="flex sm:flex-col gap-3 sm:gap-1.5">
              <span className="text-[11px] font-mono font-semibold w-6 h-6 rounded-md bg-[var(--surface-subtle)] border border-[var(--border)] flex items-center justify-center shrink-0 text-[var(--ink-muted)]">
                3
              </span>
              <div>
                <h3 className="text-[13.5px] font-semibold">Save one or all</h3>
                <p className="text-[12.5px] text-[var(--ink-muted)] leading-relaxed mt-0.5">
                  Tap Save per item or hit Download All — zero ads or popups.
                </p>
              </div>
            </div>
          </section>
        )}
      </main>

      {/* Lightbox Modal for full-size photo inspection */}
      {lightboxItem && result && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/90 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setLightboxItem(null)}
        >
          <div
            className="relative max-w-4xl w-full flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between text-white px-1">
              <span className="text-[13px] font-mono">
                {lightboxItem.item.label} ({lightboxItem.index + 1}/{result.mediaItems.length})
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    triggerDownload(
                      lightboxItem.item.url,
                      buildItemFilename(result, lightboxItem.item, lightboxItem.index),
                      lightboxItem.index
                    )
                  }
                  className="btn-primary h-9 px-4 rounded-lg text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" />
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxItem(null)}
                  className="w-9 h-9 rounded-lg bg-white/15 hover:bg-white/25 text-white flex items-center justify-center cursor-pointer"
                  aria-label="Close preview"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={buildProxyUrl(lightboxItem.item.url, {
                filename: buildItemFilename(result, lightboxItem.item, lightboxItem.index),
                inline: true,
              })}
              alt={lightboxItem.item.label}
              className="max-h-[82vh] w-auto rounded-xl object-contain"
            />
          </div>
        </div>
      )}

      {/* Footer */}
      <footer className="w-full max-w-5xl mx-auto px-4 sm:px-8 py-6 border-t border-[var(--border)] flex flex-col sm:flex-row items-center justify-between gap-2 text-[12px] text-[var(--ink-muted)]">
        <span>Guru Insta Saver — Personal ad-free utility.</span>
        <span>Reels · Videos · Carousels · Stories (with cookie)</span>
      </footer>
    </div>
  );
}
