"use client";

import { useEffect, useRef, useState } from "react";
import {
  ArrowDownToLine,
  ClipboardPaste,
  Clock,
  ExternalLink,
  Film,
  Image as ImageIcon,
  Loader2,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { buildProxyUrl, type ResolveResponse, type ResolveSuccess } from "@/lib/instagram";

interface HistoryEntry {
  shortcode: string;
  sourceUrl: string;
  title: string;
  author: string | null;
  isVideo: boolean;
  savedAt: string;
}

const HISTORY_KEY = "guru-insta-saver-history-v1";
const MAX_HISTORY = 10;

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
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ResolveSuccess | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [downloadingIndex, setDownloadingIndex] = useState<number | null>(null);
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
      setError("Paste an Instagram reel or video link first.");
      inputRef.current?.focus();
      return;
    }

    setIsLoading(true);
    setError(null);
    setResult(null);
    setActiveIndex(0);

    try {
      const res = await fetch("/api/resolve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: cleaned }),
      });

      const data = (await res.json()) as ResolveResponse;

      if (!res.ok || !data.ok) {
        setError(
          !data.ok
            ? data.error
            : "Could not fetch media from this link. Make sure it is public and try again."
        );
        return;
      }

      setResult(data);
      addHistoryEntry(data);
    } catch {
      setError("Network error while reaching the resolver. Check your connection and try again.");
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
      setError("Clipboard permission denied — paste the link manually with Ctrl/Cmd + V.");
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
    setActiveIndex(0);
    inputRef.current?.focus();
  };

  const triggerDownload = (remoteUrl: string, filename: string, index: number) => {
    setDownloadingIndex(index);
    const proxyUrl = buildProxyUrl(remoteUrl, { filename, inline: false });
    const anchor = document.createElement("a");
    anchor.href = proxyUrl;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => {
      setDownloadingIndex((current) => (current === index ? null : current));
    }, 1200);
  };

  const removeHistoryItem = (shortcode: string) => {
    persistHistory(history.filter((item) => item.shortcode !== shortcode));
  };

  const clearHistory = () => {
    persistHistory([]);
  };

  const activeMedia = result?.mediaItems[activeIndex] ?? result?.mediaItems[0] ?? null;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Header */}
      <header className="w-full max-w-3xl mx-auto px-5 sm:px-8 pt-7 pb-4 flex items-center justify-between">
        <button
          type="button"
          onClick={handleReset}
          className="flex items-center gap-3 text-left group cursor-pointer focus:outline-none"
          aria-label="Guru Insta Saver home"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src="/logo.jpg"
            alt="Guru Insta Saver logo"
            width={38}
            height={38}
            className="w-[38px] h-[38px] rounded-[10px] object-cover border border-[var(--border)] transition-transform duration-150 group-hover:scale-[1.03]"
          />
          <div className="leading-tight">
            <span className="block text-[15px] font-semibold tracking-[-0.015em]">
              Guru Insta Saver
            </span>
            <span className="block text-[12px] text-[var(--ink-muted)]">
              Reels &amp; Video Downloader
            </span>
          </div>
        </button>

        <span className="text-[12px] font-medium text-[var(--ink-muted)] tracking-[0.01em] hidden sm:inline">
          Personal · Zero Ads
        </span>
      </header>

      {/* Main */}
      <main className="flex-1 w-full max-w-3xl mx-auto px-5 sm:px-8 pt-10 sm:pt-14 pb-16">
        <section className="text-center max-w-xl mx-auto mb-9">
          <h1 className="text-[32px] sm:text-[42px] font-semibold tracking-[-0.03em] leading-[1.12] mb-3.5">
            Save Instagram Reels &amp; Videos
          </h1>
          <p className="text-[15px] sm:text-[16px] text-[var(--ink-muted)] leading-relaxed">
            Paste any public Instagram reel, video, or post link to preview and save it directly —
            clean, fast, and completely ad-free.
          </p>
        </section>

        {/* Input Form */}
        <section aria-label="Instagram URL input">
          <form
            onSubmit={handleSubmit}
            className="panel-surface rounded-2xl p-2.5 sm:p-3 flex flex-col sm:flex-row gap-2.5"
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
                placeholder="Paste Instagram reel or video link..."
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  if (error) setError(null);
                }}
                className="w-full h-12 pl-4 pr-12 sm:pr-24 rounded-xl bg-[var(--surface-subtle)] border border-transparent text-[15px] text-[var(--ink)] placeholder:text-[var(--ink-muted)] focus:outline-none focus:border-[var(--border-strong)] focus:bg-[var(--surface)] transition-colors"
                aria-label="Instagram reel or video URL"
              />
              <div className="absolute right-2 flex items-center gap-1">
                {urlInput ? (
                  <button
                    type="button"
                    id="clear-url-btn"
                    onClick={handleClear}
                    className="h-8 px-2 sm:px-2.5 rounded-lg text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface)] transition-colors flex items-center gap-1 cursor-pointer"
                    aria-label="Clear URL"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Clear</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    id="paste-url-btn"
                    onClick={() => void handlePaste()}
                    className="h-8 px-2 sm:px-2.5 rounded-lg text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface)] transition-colors flex items-center gap-1.5 cursor-pointer"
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

          {error && (
            <div
              id="error-banner"
              role="alert"
              className="mt-4 rounded-xl px-4 py-3 text-[14px] leading-snug animate-reveal"
              style={{
                background: "var(--danger-bg)",
                border: "1px solid var(--danger-border)",
                color: "var(--danger-ink)",
              }}
            >
              {error}
            </div>
          )}
        </section>

        {/* Resolved Media Result */}
        {result && activeMedia && (
          <section
            id="result-panel"
            aria-label="Fetched media preview and download"
            className="mt-8 panel-surface rounded-2xl overflow-hidden animate-reveal"
          >
            <div className="grid grid-cols-1 md:grid-cols-12">
              {/* Preview */}
              <div className="md:col-span-6 bg-[#0f0f0e] flex items-center justify-center min-h-[280px] max-h-[480px] relative">
                {activeMedia.type === "video" ? (
                  <video
                    key={activeMedia.url}
                    controls
                    playsInline
                    preload="metadata"
                    poster={
                      result.thumbnail
                        ? buildProxyUrl(result.thumbnail, {
                            filename: `guru-insta-${result.shortcode}.jpg`,
                            inline: true,
                          })
                        : undefined
                    }
                    src={buildProxyUrl(activeMedia.url, {
                      filename: `guru-insta-${result.shortcode}.mp4`,
                      inline: true,
                    })}
                    className="w-full h-full max-h-[480px] object-contain"
                  />
                ) : (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={buildProxyUrl(activeMedia.url, {
                      filename: `guru-insta-${result.shortcode}.jpg`,
                      inline: true,
                    })}
                    alt={result.title}
                    className="w-full h-full max-h-[480px] object-contain"
                  />
                )}
              </div>

              {/* Details & Download Actions */}
              <div className="md:col-span-6 p-6 flex flex-col justify-between gap-6">
                <div>
                  <div className="flex items-center justify-between gap-2 mb-3">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--ink-muted)] font-mono">
                      {activeMedia.type === "video" ? (
                        <Film className="w-3.5 h-3.5" />
                      ) : (
                        <ImageIcon className="w-3.5 h-3.5" />
                      )}
                      {result.author ? `@${result.author}` : result.shortcode}
                    </span>
                    <a
                      href={result.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[12px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] inline-flex items-center gap-1 transition-colors"
                    >
                      <span>Original</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>

                  <h2 className="text-[17px] font-semibold tracking-[-0.015em] leading-snug line-clamp-4 mb-4">
                    {result.title}
                  </h2>

                  {result.mediaItems.length > 1 && (
                    <div className="mb-4">
                      <p className="text-[12px] text-[var(--ink-muted)] mb-2">
                        {result.mediaItems.length} items found
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {result.mediaItems.map((item, idx) => (
                          <button
                            key={item.url}
                            type="button"
                            onClick={() => setActiveIndex(idx)}
                            className={`h-8 px-3 rounded-lg text-[12px] font-medium transition-colors cursor-pointer ${
                              idx === activeIndex
                                ? "bg-[var(--ink)] text-[var(--surface)]"
                                : "bg-[var(--surface-subtle)] text-[var(--ink-muted)] hover:text-[var(--ink)]"
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-2.5">
                  <button
                    id="download-media-btn"
                    type="button"
                    onClick={() => {
                      const ext = activeMedia.type === "video" ? "mp4" : "jpg";
                      const suffix = result.mediaItems.length > 1 ? `-${activeIndex + 1}` : "";
                      const filename = `guru-insta-saver-${result.shortcode}${suffix}.${ext}`;
                      triggerDownload(activeMedia.url, filename, activeIndex);
                    }}
                    className="btn-primary h-11 w-full rounded-xl text-[14px] font-semibold flex items-center justify-center gap-2 cursor-pointer"
                  >
                    <ArrowDownToLine className="w-4 h-4" />
                    <span>
                      {downloadingIndex === activeIndex
                        ? "Starting download..."
                        : activeMedia.type === "video"
                          ? "Download MP4"
                          : "Download Photo"}
                    </span>
                  </button>

                  {result.thumbnail && activeMedia.type === "video" && (
                    <button
                      id="download-cover-btn"
                      type="button"
                      onClick={() =>
                        triggerDownload(
                          result.thumbnail as string,
                          `guru-insta-saver-${result.shortcode}-cover.jpg`,
                          -1
                        )
                      }
                      className="btn-secondary h-10 w-full rounded-xl text-[13px] font-medium flex items-center justify-center gap-2 cursor-pointer"
                    >
                      <ImageIcon className="w-3.5 h-3.5" />
                      <span>Save Cover Image</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleReset}
                    className="h-9 text-[13px] font-medium text-[var(--ink-muted)] hover:text-[var(--ink)] inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Save another link</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Recent Saves */}
        {history.length > 0 && (
          <section className="mt-12" aria-label="Recent saves">
            <div className="flex items-center justify-between mb-3.5">
              <h2 className="text-[14px] font-semibold tracking-[-0.01em] flex items-center gap-1.5 text-[var(--ink)]">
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

            <div className="divide-y divide-[var(--border)] border border-[var(--border)] rounded-2xl bg-[var(--surface)] overflow-hidden">
              {history.map((item) => (
                <div
                  key={item.shortcode}
                  className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[var(--surface-subtle)] transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setUrlInput(item.sourceUrl);
                      void resolveUrl(item.sourceUrl);
                    }}
                    className="flex-1 min-w-0 text-left flex items-center gap-3 cursor-pointer"
                  >
                    <div className="w-8 h-8 rounded-lg bg-[var(--surface-subtle)] border border-[var(--border)] flex items-center justify-center shrink-0 text-[var(--ink-muted)]">
                      {item.isVideo ? (
                        <Film className="w-3.5 h-3.5" />
                      ) : (
                        <ImageIcon className="w-3.5 h-3.5" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-[13.5px] font-medium truncate text-[var(--ink)]">
                        {item.title}
                      </p>
                      <p className="text-[12px] text-[var(--ink-muted)] font-mono truncate">
                        {item.author ? `@${item.author}` : item.shortcode} ·{" "}
                        {formatRelativeTime(item.savedAt)}
                      </p>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => removeHistoryItem(item.shortcode)}
                    className="p-2 rounded-lg text-[var(--ink-muted)] hover:text-[var(--ink)] hover:bg-[var(--surface)] transition-colors shrink-0 cursor-pointer"
                    aria-label={`Remove ${item.shortcode} from history`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Quiet 3-step guide */}
        {!result && (
          <section className="mt-14 pt-8 border-t border-[var(--border)] grid grid-cols-1 sm:grid-cols-3 gap-6 text-left">
            <div>
              <p className="text-[12px] font-mono text-[var(--ink-muted)] mb-1">01</p>
              <h3 className="text-[14px] font-semibold mb-1">Copy the link</h3>
              <p className="text-[13.5px] text-[var(--ink-muted)] leading-relaxed">
                Tap Share on any public Instagram reel or video and copy the URL.
              </p>
            </div>
            <div>
              <p className="text-[12px] font-mono text-[var(--ink-muted)] mb-1">02</p>
              <h3 className="text-[14px] font-semibold mb-1">Paste &amp; fetch</h3>
              <p className="text-[13.5px] text-[var(--ink-muted)] leading-relaxed">
                Drop the link above to extract the direct stream and preview it inline.
              </p>
            </div>
            <div>
              <p className="text-[12px] font-mono text-[var(--ink-muted)] mb-1">03</p>
              <h3 className="text-[14px] font-semibold mb-1">Save cleanly</h3>
              <p className="text-[13.5px] text-[var(--ink-muted)] leading-relaxed">
                Download the MP4 straight to your device — no popups, timers, or ads.
              </p>
            </div>
          </section>
        )}
      </main>

      {/* Footer */}
      <footer className="w-full max-w-3xl mx-auto px-5 sm:px-8 py-6 border-t border-[var(--border)] flex flex-col sm:flex-row items-center justify-between gap-2 text-[12px] text-[var(--ink-muted)]">
        <span>Guru Insta Saver — Personal ad-free utility.</span>
        <span>Supports public Instagram reels, videos &amp; posts.</span>
      </footer>
    </div>
  );
}
