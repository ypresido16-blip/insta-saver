# Guru Insta Saver

A personal, ad-free web app for previewing and downloading public Instagram reels, videos, and posts in full quality.

## Features

- **Zero ads & zero trackers** — clean personal interface built for speed.
- **Direct preview & download** — inline HTML5 video player and proxied MP4 download (`Content-Disposition: attachment`) with Range header support.
- **Multi-strategy resolver** — extracts public Instagram media via GraphQL, embed metadata, direct page parsing, and an optional `yt-dlp` fallback.
- **Recent saves history** — stored locally in your browser (`localStorage`).
- **SSRF-safe media proxy** — `/api/download` strictly allowlists HTTPS Instagram and Meta CDN hostnames.
- **Light & dark mode** — automatically matches your system preference.

## Getting Started

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000), paste any public Instagram reel, video, or post link, and click **Fetch Media**.

## Scripts

- `npm run dev` — start the development server
- `npm run build` — build for production
- `npm run start` — run the production server
- `npm run lint` — run ESLint
