"use client";

import { useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowDownToLine,
  Check,
  ClipboardPaste,
  Clock,
  Copy,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Layers,
  Loader2,
  Maximize2,
  Play,
  Trash2,
  X,
} from "lucide-react";
import {
  buildProxyUrl,
  type MediaItem,
  type ResolveResponse,
  type ResolveSuccess,
} from "@/lib/instagram";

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

export default function InstaSaverApp() {
  const [urlInput, setUrlInput] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<{ message: string; isStoryAuth?: boolean } | null>(null);
  const [result, setResult] = useState<ResolveSuccess | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const [downloadedIndices, setDownloadedIndices] = useState<Set<number>>(new Set());
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadLabel, setDownloadLabel] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [copiedCaption, setCopiedCaption] = useState(false);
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
    setActiveIndex(0);
    setSelectedIndices(new Set());
    setDownloadedIndices(new Set());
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
        setError({
          message: !data.ok
            ? data.error
            : "Could not fetch media from this link. Make sure it is public and try again.",
          isStoryAuth: !data.ok && data.code === "STORY_AUTH_REQUIRED",
        });
        return;
      }

      setResult(data);
      // Pre-select all items so one tap downloads everything!
      setSelectedIndices(new Set(data.mediaItems.map((_, idx) => idx)));
      addHistoryEntry(data);
    } catch {
      setError({
        message: "Network error while fetching. Check your connection and try again.",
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
        setUrlInput(text.trim());
        inputRef.current?.focus();
      }
    } catch {
      setError({ message: "Paste manually using long-press or Ctrl/Cmd + V." });
      inputRef.current?.focus();
    }
  };

  const handleClear = () => {
    setUrlInput("");
    setError(null);
    inputRef.current?.focus();
  };

  const handleCloseResult = () => {
    setResult(null);
    setActiveIndex(0);
    setSelectedIndices(new Set());
    setLightboxItem(null);
  };

  const toggleSelect = (index: number) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  };

  const allSelected = Boolean(result && selectedIndices.size === result.mediaItems.length);

  const toggleSelectAll = () => {
    if (!result) return;
    if (allSelected) {
      setSelectedIndices(new Set());
    } else {
      setSelectedIndices(new Set(result.mediaItems.map((_, idx) => idx)));
    }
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

  const handleDownloadSelected = async () => {
    if (!result || isDownloading || selectedIndices.size === 0) return;
    const indices = Array.from(selectedIndices).sort((a, b) => a - b);
    setIsDownloading(true);
    for (let i = 0; i < indices.length; i++) {
      const idx = indices[i];
      const item = result.mediaItems[idx];
      if (!item) continue;
      setDownloadLabel(
        indices.length > 1 ? `Downloading ${i + 1}/${indices.length}...` : "Downloading..."
      );
      triggerDownload(item.url, buildItemFilename(result, item, idx), idx);
      if (i < indices.length - 1) {
        await new Promise((resolve) => window.setTimeout(resolve, 650));
      }
    }
    setDownloadLabel(
      indices.length > 1 ? `Saved ${indices.length} items` : "Saved"
    );
    window.setTimeout(() => {
      setIsDownloading(false);
      setDownloadLabel(null);
    }, 1600);
  };

  const handleCopyCaption = async () => {
    if (!result?.title) return;
    try {
      await navigator.clipboard.writeText(result.title);
      setCopiedCaption(true);
      window.setTimeout(() => setCopiedCaption(false), 1600);
    } catch {
      // ignore
    }
  };

  const removeHistoryItem = (shortcode: string) => {
    persistHistory(history.filter((item) => item.shortcode !== shortcode));
  };

  const clearHistory = () => {
    persistHistory([]);
  };

  const activeMedia = result?.mediaItems[activeIndex] ?? result?.mediaItems[0] ?? null;
  const activeFilename =
    result && activeMedia ? buildItemFilename(result, activeMedia, activeIndex) : "";
  const activeInlineUrl = activeMedia
    ? buildProxyUrl(activeMedia.url, { filename: activeFilename, inline: true })
    : "";
  const activePosterUrl =
    result && activeMedia && (activeMedia.thumbnail || result.thumbnail)
      ? buildProxyUrl((activeMedia.thumbnail || result.thumbnail) as string, {
          filename: `guru-insta-${result.shortcode}-thumb.jpg`,
          inline: true,
        })
      : undefined;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Solid Sticky Header — never bleeds content underneath */}
      <header className="sticky top-0 z-30 header-solid">
        <div className="w-full max-w-lg mx-auto px-4 h-14 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              setUrlInput("");
              setResult(null);
              setError(null);
            }}
            className="flex items-center gap-2.5 cursor-pointer focus:outline-none"
            aria-label="Guru Insta Saver home"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src="/logo.jpg"
              alt="Guru Insta Saver"
              width={32}
              height={32}
              className="w-8 h-8 rounded-[9px] object-cover border border-[var(--border)]"
            />
            <span className="text-[16px] font-semibold tracking-[-0.02em]">
              Guru Insta Saver
            </span>
          </button>

          <span className="text-[11px] font-semibold px-2.5 py-1 rounded-full bg-[var(--accent-soft)] text-[var(--accent)]">
            No Ads
          </span>
        </div>
      </header>

      {/* Main Column — clean, compact, mobile-first like InSaver */}
      <main className="flex-1 w-full max-w-lg mx-auto px-4 pt-4 pb-12">
        {/* Single-Line URL Bar */}
        <form
          onSubmit={handleSubmit}
          className="flex items-center gap-1.5 p-1.5 rounded-2xl bg-[var(--surface)] border border-[var(--border)] focus-within:border-[var(--border-strong)] transition-colors"
        >
          <input
            ref={inputRef}
            id="instagram-url-input"
            type="text"
            inputMode="url"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="Paste Instagram link..."
            value={urlInput}
            onChange={(e) => {
              setUrlInput(e.target.value);
              if (error) setError(null);
            }}
            className="flex-1 min-w-0 h-10 pl-3 pr-1 bg-transparent text-[14px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:outline-none"
            aria-label="Instagram URL"
          />

          {urlInput ? (
            <button
              type="button"
              onClick={handleClear}
              className="w-8 h-8 rounded-full bg-[var(--surface-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink)] flex items-center justify-center shrink-0 cursor-pointer"
              aria-label="Clear URL"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handlePaste()}
              className="w-8 h-8 rounded-full bg-[var(--surface-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink)] flex items-center justify-center shrink-0 cursor-pointer"
              aria-label="Paste from clipboard"
            >
              <ClipboardPaste className="w-4 h-4" />
            </button>
          )}

          <div className="w-px h-6 bg-[var(--border)] mx-0.5 shrink-0" />

          <button
            id="fetch-media-btn"
            type="submit"
            disabled={isLoading}
            className="btn-primary h-10 px-4 rounded-xl text-[13.5px] font-semibold shrink-0 flex items-center gap-1.5 cursor-pointer"
          >
            {isLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <span>Download</span>
            )}
          </button>
        </form>

        <p className="mt-2 px-1 text-[11.5px] text-[var(--ink-muted)] text-center">
          Reels · Videos · Carousels · Photos · Share links · Stories
        </p>

        {/* Error / Story Cookie Notice */}
        {error && (
          <div
            role="alert"
            className="mt-4 rounded-2xl p-3.5 text-[13px] leading-relaxed flex items-start gap-2.5 animate-reveal"
            style={{
              background: error.isStoryAuth ? "var(--warn-bg)" : "var(--danger-bg)",
              border: `1px solid ${error.isStoryAuth ? "var(--warn-border)" : "var(--danger-border)"}`,
              color: error.isStoryAuth ? "var(--warn-ink)" : "var(--danger-ink)",
            }}
          >
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="min-w-0 flex-1">
              {error.isStoryAuth ? (
                <>
                  <p className="font-semibold mb-1">Stories need an Instagram session cookie</p>
                  <p className="opacity-90">
                    Meta blocks anonymous Story downloads. In Vercel → Settings → Environment
                    Variables, add <code className="font-mono text-[12px]">INSTAGRAM_COOKIE</code>{" "}
                    with your <code className="font-mono text-[12px]">sessionid</code> value, then
                    redeploy.
                  </p>
                </>
              ) : (
                <p>{error.message}</p>
              )}
            </div>
          </div>
        )}

        {/* Loading Shimmer */}
        {isLoading && (
          <div className="mt-4 panel-surface rounded-2xl overflow-hidden animate-reveal">
            <div className="skeleton aspect-[4/5] w-full max-h-[340px]" />
            <div className="p-4 space-y-3">
              <div className="flex justify-between">
                <div className="skeleton h-4 w-28 rounded" />
                <div className="skeleton h-4 w-20 rounded" />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="skeleton aspect-[3/4] rounded-xl" />
                <div className="skeleton aspect-[3/4] rounded-xl" />
                <div className="skeleton aspect-[3/4] rounded-xl" />
              </div>
              <div className="skeleton h-12 w-full rounded-full" />
            </div>
          </div>
        )}

        {/* Result View — Preview + InSaver-style Selectable Download Options */}
        {result && activeMedia && !isLoading && (
          <div className="mt-4 space-y-3 animate-reveal">
            {/* Media Preview Card */}
            <div className="panel-surface rounded-2xl overflow-hidden">
              <div className="relative bg-black flex items-center justify-center max-h-[420px] min-h-[240px]">
                {activeMedia.type === "video" ? (
                  <video
                    key={activeMedia.url}
                    controls
                    playsInline
                    preload="metadata"
                    poster={activePosterUrl}
                    src={activeInlineUrl}
                    className="w-full max-h-[420px] object-contain"
                  />
                ) : (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={activeInlineUrl}
                    alt={result.title}
                    onClick={() => setLightboxItem({ item: activeMedia, index: activeIndex })}
                    className="w-full max-h-[420px] object-contain cursor-zoom-in"
                  />
                )}

                {activeMedia.type === "image" && (
                  <button
                    type="button"
                    onClick={() => setLightboxItem({ item: activeMedia, index: activeIndex })}
                    aria-label="Open full preview"
                    className="absolute bottom-2.5 right-2.5 w-8 h-8 rounded-lg bg-black/70 text-white flex items-center justify-center cursor-pointer"
                  >
                    <Maximize2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Compact Caption Strip */}
              <div className="px-3.5 py-2.5 flex items-center justify-between gap-2 border-t border-[var(--border)]">
                <p className="text-[12.5px] text-[var(--ink-muted)] truncate flex-1">
                  {result.title}
                </p>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => void handleCopyCaption()}
                    className="h-7 px-2 rounded-lg text-[11.5px] text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-subtle)] inline-flex items-center gap-1 cursor-pointer"
                    aria-label="Copy caption"
                  >
                    {copiedCaption ? (
                      <Check className="w-3 h-3 text-[var(--success)]" />
                    ) : (
                      <Copy className="w-3 h-3" />
                    )}
                    <span>{copiedCaption ? "Copied" : "Copy"}</span>
                  </button>
                  <a
                    href={result.sourceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-7 w-7 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface-subtle)] flex items-center justify-center"
                    aria-label="Open on Instagram"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
              </div>
            </div>

            {/* Download Options Panel (matches user's reference UI cleanly) */}
            <div className="panel-surface rounded-2xl overflow-hidden">
              {/* Author bar */}
              <div className="px-4 py-3 flex items-center justify-between gap-2 border-b border-[var(--border)]">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center font-semibold text-[13px] shrink-0">
                    {(result.author || "IG").slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0 leading-tight">
                    <p className="text-[14px] font-semibold truncate">
                      {result.author ? result.author : result.shortcode}
                    </p>
                    <p className="text-[11px] text-[var(--ink-muted)] font-mono">
                      {result.mediaItems.length}{" "}
                      {result.mediaItems.length === 1 ? "file found" : "files found"}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={handleCloseResult}
                  className="w-8 h-8 rounded-lg hover:bg-[var(--surface-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink)] flex items-center justify-center cursor-pointer"
                  aria-label="Close results"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div className="p-4">
                {/* Download Options header + Deselect All */}
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-[13.5px] font-semibold text-[var(--ink-muted)]">
                    Download Options
                  </h2>
                  {result.mediaItems.length > 1 && (
                    <button
                      type="button"
                      onClick={toggleSelectAll}
                      className="text-[13px] font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                    >
                      {allSelected ? "Deselect All" : "Select All"}
                    </button>
                  )}
                </div>

                {/* 3-Column Selectable Thumbnail Grid */}
                <div className="grid grid-cols-3 gap-2">
                  {result.mediaItems.map((item, idx) => {
                    const isSelected = selectedIndices.has(idx);
                    const isActive = idx === activeIndex;
                    const isSaved = downloadedIndices.has(idx);
                    const thumbRemote = item.thumbnail || (item.type === "image" ? item.url : null);
                    const thumbSrc = thumbRemote
                      ? buildProxyUrl(thumbRemote, {
                          filename: `guru-insta-${result.shortcode}-thumb-${idx + 1}.jpg`,
                          inline: true,
                        })
                      : null;

                    return (
                      <div
                        key={`${item.url}-${idx}`}
                        onClick={() => {
                          toggleSelect(idx);
                          setActiveIndex(idx);
                        }}
                        className={`relative aspect-[3/4] rounded-xl overflow-hidden bg-[var(--surface-subtle)] cursor-pointer select-none border-2 transition-all ${
                          isSelected
                            ? "border-[var(--accent)]"
                            : isActive
                              ? "border-[var(--border-strong)]"
                              : "border-transparent"
                        }`}
                      >
                        {thumbSrc ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={thumbSrc}
                            alt={`Slide ${idx + 1}`}
                            loading="lazy"
                            className={`w-full h-full object-cover transition-opacity ${
                              isSelected ? "opacity-100" : "opacity-55"
                            }`}
                          />
                        ) : (
                          <div className="w-full h-full flex items-center justify-center text-[var(--ink-muted)]">
                            {item.type === "video" ? (
                              <Play className="w-6 h-6" />
                            ) : (
                              <ImageIcon className="w-6 h-6" />
                            )}
                          </div>
                        )}

                        {/* Top-left Checkmark Badge */}
                        <span
                          className={`absolute top-1.5 left-1.5 w-6 h-6 rounded-md flex items-center justify-center transition-colors shadow-sm ${
                            isSelected
                              ? "bg-[var(--accent)] text-white"
                              : "bg-black/55 text-transparent border border-white/60"
                          }`}
                        >
                          <Check className="w-3.5 h-3.5 stroke-[3]" />
                        </span>

                        {/* Top-right Type Icon */}
                        <span className="absolute top-1.5 right-1.5 w-6 h-6 rounded-md bg-black/55 text-white flex items-center justify-center backdrop-blur-sm">
                          {item.type === "video" ? (
                            <Film className="w-3.5 h-3.5" />
                          ) : (
                            <ImageIcon className="w-3.5 h-3.5" />
                          )}
                        </span>

                        {/* Bottom Saved indicator */}
                        {isSaved && (
                          <span className="absolute bottom-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/75 text-[10px] font-semibold text-white">
                            Saved
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>

                {/* Big Pill Download CTA */}
                <button
                  id="download-selected-btn"
                  type="button"
                  disabled={isDownloading || selectedIndices.size === 0}
                  onClick={() => void handleDownloadSelected()}
                  className="btn-primary mt-4 w-full h-12 rounded-full text-[15px] font-semibold flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isDownloading ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      <span>{downloadLabel}</span>
                    </>
                  ) : (
                    <>
                      <ArrowDownToLine className="w-4 h-4" />
                      <span>Download ({selectedIndices.size})</span>
                    </>
                  )}
                </button>

                {/* Optional cover button when it's a single reel */}
                {result.mediaItems.length === 1 &&
                  result.thumbnail &&
                  result.mediaItems[0].type === "video" && (
                    <button
                      type="button"
                      onClick={() =>
                        triggerDownload(
                          result.thumbnail as string,
                          `guru-insta-${result.shortcode}-cover.jpg`,
                          -1
                        )
                      }
                      className="btn-secondary mt-2.5 w-full h-10 rounded-full text-[13px] font-medium flex items-center justify-center gap-1.5 cursor-pointer"
                    >
                      <ImageIcon className="w-3.5 h-3.5" />
                      Save Cover Photo
                    </button>
                  )}
              </div>
            </div>
          </div>
        )}

        {/* Recent Saves */}
        {history.length > 0 && (
          <section className="mt-7" aria-label="Recent saves">
            <div className="flex items-center justify-between mb-2.5 px-1">
              <h2 className="text-[13px] font-semibold text-[var(--ink-muted)] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5" />
                <span>Recent Saves</span>
              </h2>
              <button
                type="button"
                onClick={clearHistory}
                className="text-[12px] text-[var(--ink-muted)] hover:text-[var(--ink)] cursor-pointer"
              >
                Clear all
              </button>
            </div>

            <div className="space-y-2">
              {history.map((item) => (
                <div
                  key={item.shortcode}
                  className="card-surface rounded-xl px-3 py-2.5 flex items-center justify-between gap-2.5"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setUrlInput(item.sourceUrl);
                      void resolveUrl(item.sourceUrl);
                    }}
                    className="flex-1 min-w-0 text-left flex items-center gap-2.5 cursor-pointer"
                  >
                    <div className="w-9 h-9 rounded-lg bg-[var(--surface-subtle)] flex items-center justify-center shrink-0 text-[var(--ink-muted)]">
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
                        {item.itemCount > 1 ? ` · ${item.itemCount} files` : ""} ·{" "}
                        {formatRelativeTime(item.savedAt)}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => removeHistoryItem(item.shortcode)}
                    className="p-2 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink)] shrink-0 cursor-pointer"
                    aria-label={`Remove ${item.shortcode}`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Minimal idle empty state */}
        {!result && !isLoading && history.length === 0 && (
          <div className="mt-14 text-center text-[var(--ink-muted)] space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-[var(--surface)] border border-[var(--border)] mx-auto flex items-center justify-center">
              <ArrowDownToLine className="w-5 h-5 text-[var(--accent)]" />
            </div>
            <p className="text-[14px] font-medium text-[var(--ink)]">Ready to save</p>
            <p className="text-[12.5px] max-w-xs mx-auto">
              Copy any Instagram link and paste it above. Multi-photo &amp; video posts appear in a
              selectable grid.
            </p>
          </div>
        )}
      </main>

      {/* Photo Lightbox */}
      {lightboxItem && result && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-black/92 flex items-center justify-center p-4"
          onClick={() => setLightboxItem(null)}
        >
          <div
            className="max-w-lg w-full flex flex-col items-center gap-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between text-white">
              <span className="text-[12.5px] font-mono">
                {lightboxItem.index + 1} / {result.mediaItems.length}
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
                  className="btn-primary h-9 px-4 rounded-full text-[12.5px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <ArrowDownToLine className="w-3.5 h-3.5" />
                  Save
                </button>
                <button
                  type="button"
                  onClick={() => setLightboxItem(null)}
                  className="w-9 h-9 rounded-full bg-white/15 text-white flex items-center justify-center cursor-pointer"
                  aria-label="Close"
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
              alt="Full preview"
              className="max-h-[82vh] w-auto rounded-xl object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
