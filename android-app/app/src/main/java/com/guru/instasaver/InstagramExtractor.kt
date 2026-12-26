package com.guru.instasaver

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.InputStreamReader
import java.math.BigInteger
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * Standalone on-device Instagram media extractor.
 *
 * Public Reels, Videos, Photos, Carousels, and Share links work WITHOUT logging in
 * because requests run directly from the user's phone IP using anonymous endpoints
 * (Embed JSON, link-preview HTML, GraphQL, and public embed proxies).
 *
 * Optional session cookies are only required for Instagram Stories/Highlights.
 */
object InstagramExtractor {

    private const val DESKTOP_UA =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    private const val MOBILE_UA =
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
    private const val FB_BOT_UA =
        "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)"
    private const val TWITTER_BOT_UA = "Twitterbot/1.0"
    private const val DISCORD_BOT_UA = "Discordbot/2.0; +https://discordapp.com"

    private val IG_APP_IDS = listOf("1217981644879628", "936619743392459")
    private val GRAPHQL_DOC_IDS = listOf("10015901848480474", "8845758582119845", "9510064595728286")

    private val SHORTCODE_REGEX = Regex("^[A-Za-z0-9_-]{5,64}$")
    private val USERNAME_REGEX = Regex("^[A-Za-z0-9._]{1,40}$")
    private val DIGITS_REGEX = Regex("^\\d{5,32}$")

    private val ALLOWED_IG_HOSTS = setOf(
        "instagram.com", "www.instagram.com", "m.instagram.com",
        "instagr.am", "www.instagr.am",
        "ddinstagram.com", "www.ddinstagram.com",
        "kkinstagram.com", "www.kkinstagram.com",
        "vxinstagram.com", "www.vxinstagram.com",
        "instagramez.com", "www.instagramez.com"
    )

    private val ALLOWED_CDN_SUFFIXES = listOf(
        ".cdninstagram.com", ".fbcdn.net", ".instagram.com",
        ".kkinstagram.com", ".vxinstagram.com", ".ddinstagram.com", ".instagramez.com"
    )

    private const val IG_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"

    private data class Candidate(
        val title: String,
        val author: String?,
        val thumbnail: String?,
        val mediaItems: List<MediaItem>,
        val source: String,
        val isComplete: Boolean
    )

    private data class HttpResult(
        val code: Int,
        val body: String,
        val finalUrl: String,
        val contentType: String
    )

    fun extractInstagramUrlFromText(rawInput: String): String {
        val trimmed = rawInput.trim()
        if (trimmed.isEmpty()) return ""
        val match = Regex(
            "(https?://)?(?:www\\.|m\\.)?(?:instagram\\.com|instagr\\.am)/[^\\s\"'<>]+",
            RegexOption.IGNORE_CASE
        ).find(trimmed)
        if (match != null) {
            val found = match.value
            return if (Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(found)) found
            else "https://$found"
        }
        return trimmed
    }

    fun parseInstagramUrl(rawInput: String): ParsedInstagramUrl? {
        val extracted = extractInstagramUrlFromText(rawInput)
        if (extracted.isEmpty()) return null

        val candidate = if (Regex("^https?://", RegexOption.IGNORE_CASE).containsMatchIn(extracted)) {
            extracted
        } else {
            "https://$extracted"
        }

        val url = try {
            URL(candidate)
        } catch (_: Exception) {
            return null
        }

        if (url.protocol != "https" && url.protocol != "http") return null
        val host = url.host.lowercase()
        if (host !in ALLOWED_IG_HOSTS) return null

        val segments = url.path.split("/").filter { it.isNotEmpty() }
        if (segments.isEmpty()) return null

        // Stories & Highlights
        if (segments[0].equals("stories", ignoreCase = true) && segments.size >= 2) {
            val second = segments[1]
            val third = segments.getOrNull(2)
            if (second.equals("highlights", ignoreCase = true) && third != null && SHORTCODE_REGEX.matches(third)) {
                return ParsedInstagramUrl(
                    shortcode = third,
                    normalizedUrl = "https://www.instagram.com/stories/highlights/$third/",
                    kind = "story",
                    needsRedirect = false,
                    storyUsername = "highlights",
                    storyId = third
                )
            }
            if (USERNAME_REGEX.matches(second)) {
                val hasId = third != null && DIGITS_REGEX.matches(third)
                val clean = if (hasId) {
                    "https://www.instagram.com/stories/$second/$third/"
                } else {
                    "https://www.instagram.com/stories/$second/"
                }
                return ParsedInstagramUrl(
                    shortcode = if (hasId) third else second,
                    normalizedUrl = clean,
                    kind = "story",
                    needsRedirect = false,
                    storyUsername = second,
                    storyId = if (hasId) third else null
                )
            }
        }

        // Mobile /share/... URLs
        val shareIdx = segments.indexOfFirst { it.equals("share", ignoreCase = true) }
        if (shareIdx != -1 && segments.size > shareIdx + 1) {
            val cleanPath = "/" + segments.subList(shareIdx, segments.size).joinToString("/") + "/"
            return ParsedInstagramUrl(
                shortcode = null,
                normalizedUrl = "https://www.instagram.com$cleanPath",
                kind = "share",
                needsRedirect = true
            )
        }

        // /reel/CODE, /reels/CODE, /p/CODE, /tv/CODE
        for (i in 0 until segments.size - 1) {
            val seg = segments[i].lowercase()
            if (seg == "reel" || seg == "reels" || seg == "p" || seg == "tv") {
                val next = segments[i + 1]
                if (SHORTCODE_REGEX.matches(next)) {
                    val kind = if (seg == "reels") "reel" else seg
                    return ParsedInstagramUrl(
                        shortcode = next,
                        normalizedUrl = "https://www.instagram.com/$kind/$next/",
                        kind = kind,
                        needsRedirect = false
                    )
                }
            }
        }
        return null
    }

    fun isAllowedMediaUrl(rawUrl: String): Boolean {
        return try {
            val u = URL(rawUrl)
            if (u.protocol != "https") return false
            val host = u.host.lowercase()
            if (host in ALLOWED_IG_HOSTS) return true
            ALLOWED_CDN_SUFFIXES.any { host.endsWith(it) }
        } catch (_: Exception) {
            false
        }
    }

    fun sanitizeFilename(name: String): String {
        val cleaned = name
            .replace(Regex("[^A-Za-z0-9._-]+"), "-")
            .replace(Regex("-+"), "-")
            .trim('-')
            .take(80)
        return cleaned.ifEmpty { "guru-insta-saver-media.mp4" }
    }

    fun resolve(
        rawInput: String,
        optionalCookie: String?,
        rapidApiKey: String? = null,
        rapidApiHost: String = SessionStore.DEFAULT_RAPIDAPI_HOST
    ): ResolveResult {
        val parsed = parseInstagramUrl(rawInput)
            ?: return ResolveResult.Error(
                "Paste a valid Instagram link — Reel, Post/Carousel, Video, Story, or Share link."
            )

        // Stories use RapidAPI (no Instagram login required) or optional on-device cookie
        if (parsed.kind == "story") {
            return resolveStories(parsed, optionalCookie, rapidApiKey, rapidApiHost)
        }

        var shortcode = parsed.shortcode
        var normalizedUrl = parsed.normalizedUrl

        if (parsed.needsRedirect || shortcode == null) {
            val redirected = resolveShareUrl(normalizedUrl)
                ?: return ResolveResult.Error(
                    "Could not follow this Instagram share link. Open the post in Instagram and copy the direct /reel/ or /p/ link."
                )
            shortcode = redirected.first
            normalizedUrl = redirected.second
        }

        val strategies = listOf<() -> Candidate?>(
            { if (!optionalCookie.isNullOrEmpty()) tryV1MediaInfo(shortcode, optionalCookie) else null },
            { tryEmbedExtraction(shortcode, optionalCookie) },
            { tryGraphqlPost(shortcode, optionalCookie) },
            { tryJsonEndpoint(shortcode, optionalCookie) },
            { tryPageExtraction(shortcode, normalizedUrl, optionalCookie) },
            { tryProxyEmbeds(shortcode) }
        )

        var best: Candidate? = null
        for (strategy in strategies) {
            try {
                val cand = strategy()
                if (cand != null && cand.mediaItems.isNotEmpty()) {
                    best = pickBetter(best, cand)
                    if (best.isComplete) break
                }
            } catch (_: Throwable) {
                // Move on to next strategy
            }
        }

        if (best == null || best.mediaItems.isEmpty()) {
            return ResolveResult.Error(
                "Could not fetch this post right now. Make sure it is public and your internet connection is active, then try again."
            )
        }

        val isVideo = best.mediaItems.any { it.isVideo }
        return ResolveResult.Success(
            ResolveSuccess(
                shortcode = shortcode,
                sourceUrl = normalizedUrl,
                title = best.title,
                author = best.author,
                thumbnail = best.thumbnail,
                isVideo = isVideo,
                mediaItems = best.mediaItems,
                source = best.source
            )
        )
    }

    private fun pickBetter(current: Candidate?, next: Candidate): Candidate {
        if (current == null) return next
        if (next.isComplete && !current.isComplete && next.mediaItems.size >= current.mediaItems.size) {
            return next
        }
        if (next.mediaItems.size > current.mediaItems.size) return next
        if (next.mediaItems.size == current.mediaItems.size && next.isComplete && !current.isComplete) {
            return next
        }
        return current
    }

    private fun shortcodeToMediaId(shortcode: String): String? {
        val clean = shortcode.trim()
        if (clean.isEmpty()) return null
        var id = BigInteger.ZERO
        val base = BigInteger.valueOf(64)
        for (ch in clean) {
            val idx = IG_ALPHABET.indexOf(ch)
            if (idx < 0) return null
            id = id.multiply(base).add(BigInteger.valueOf(idx.toLong()))
        }
        return id.toString()
    }

    private fun httpGet(
        urlStr: String,
        headers: Map<String, String>,
        timeoutMs: Int = 9000,
        followRedirects: Boolean = true
    ): HttpResult? {
        var currentUrl = urlStr
        var redirects = 0
        while (redirects <= 5) {
            val conn = (URL(currentUrl).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                instanceFollowRedirects = false
                for ((k, v) in headers) setRequestProperty(k, v)
            }
            return try {
                val code = conn.responseCode
                if (followRedirects && code in listOf(301, 302, 303, 307, 308)) {
                    val loc = conn.getHeaderField("Location")
                    conn.disconnect()
                    if (loc.isNullOrEmpty()) return null
                    currentUrl = URL(URL(currentUrl), loc).toString()
                    redirects++
                    continue
                }
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val body = stream?.let {
                    BufferedReader(InputStreamReader(it, Charsets.UTF_8)).use { br -> br.readText() }
                }.orEmpty()
                val contentType = conn.contentType.orEmpty()
                HttpResult(code, body, currentUrl, contentType)
            } catch (_: Throwable) {
                null
            } finally {
                conn.disconnect()
            }
        }
        return null
    }

    private fun httpPostForm(
        urlStr: String,
        headers: Map<String, String>,
        formBody: String,
        timeoutMs: Int = 9000
    ): HttpResult? {
        val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            doOutput = true
            connectTimeout = timeoutMs
            readTimeout = timeoutMs
            for ((k, v) in headers) setRequestProperty(k, v)
            setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
        }
        return try {
            conn.outputStream.use { it.write(formBody.toByteArray(Charsets.UTF_8)) }
            val code = conn.responseCode
            val stream = if (code in 200..299) conn.inputStream else conn.errorStream
            val body = stream?.let {
                BufferedReader(InputStreamReader(it, Charsets.UTF_8)).use { br -> br.readText() }
            }.orEmpty()
            HttpResult(code, body, conn.url.toString(), conn.contentType.orEmpty())
        } catch (_: Throwable) {
            null
        } finally {
            conn.disconnect()
        }
    }

    private fun buildCookieHeaders(cookie: String, referer: String = "https://www.instagram.com/"): Map<String, String> {
        val csrf = SessionStore.extractValue(cookie, "csrftoken") ?: "RVDUooU5MYsBbS1CNN3CzVAuEP8oHB52"
        return mapOf(
            "User-Agent" to DESKTOP_UA,
            "X-IG-App-ID" to IG_APP_IDS[1],
            "X-ASBD-ID" to "129477",
            "X-CSRFToken" to csrf,
            "X-Requested-With" to "XMLHttpRequest",
            "Origin" to "https://www.instagram.com",
            "Referer" to referer,
            "Cookie" to cookie,
            "Accept" to "application/json, text/plain, */*",
            "Accept-Language" to "en-US,en;q=0.9"
        )
    }

    private fun resolveShareUrl(shareUrl: String): Pair<String, String>? {
        val uas = listOf(FB_BOT_UA, DESKTOP_UA, MOBILE_UA)
        for (ua in uas) {
            val res = httpGet(
                shareUrl,
                mapOf(
                    "User-Agent" to ua,
                    "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language" to "en-US,en;q=0.9"
                ),
                timeoutMs = 8000,
                followRedirects = true
            ) ?: continue

            val finalParsed = parseInstagramUrl(res.finalUrl)
            if (finalParsed?.shortcode != null && !finalParsed.needsRedirect) {
                return finalParsed.shortcode to finalParsed.normalizedUrl
            }

            val canonical = extractMetaContent(res.body, "og:url")
                ?: Regex("<link[^>]+rel=[\"']canonical[\"'][^>]+href=[\"']([^\"']+)[\"']", RegexOption.IGNORE_CASE)
                    .find(res.body)?.groupValues?.getOrNull(1)
                ?: Regex("https?://(?:www\\.)?instagram\\.com/(?:reel|reels|p|tv)/[A-Za-z0-9_-]{5,32}", RegexOption.IGNORE_CASE)
                    .find(res.body)?.value

            if (!canonical.isNullOrEmpty()) {
                val p = parseInstagramUrl(decodeHtmlEntities(canonical))
                if (p?.shortcode != null) {
                    return p.shortcode to p.normalizedUrl
                }
            }
        }
        return null
    }

    private fun tryV1MediaInfo(shortcode: String, cookie: String): Candidate? {
        val mediaId = shortcodeToMediaId(shortcode) ?: return null
        val res = httpGet(
            "https://www.instagram.com/api/v1/media/$mediaId/info/",
            buildCookieHeaders(cookie, "https://www.instagram.com/p/$shortcode/"),
            timeoutMs = 8000
        ) ?: return null
        if (res.code !in 200..299 || !res.body.trimStart().startsWith("{")) return null
        val json = JSONObject(res.body)
        val items = json.optJSONArray("items") ?: return null
        val first = items.optJSONObject(0) ?: return null
        return parseMediaObject(first, shortcode, "json")
    }

    private fun tryGraphqlPost(shortcode: String, cookie: String?): Candidate? {
        val endpoints = listOf(
            "https://www.instagram.com/api/graphql",
            "https://www.instagram.com/graphql/query"
        )
        val varsEncoded = URLEncoder.encode(
            JSONObject().put("shortcode", shortcode).toString(),
            "UTF-8"
        )
        for (docId in GRAPHQL_DOC_IDS) {
            for (ep in endpoints) {
                val headers = mutableMapOf(
                    "User-Agent" to DESKTOP_UA,
                    "X-IG-App-ID" to IG_APP_IDS[1],
                    "X-ASBD-ID" to "129477",
                    "X-FB-LSD" to "AVqbxe3J_YA",
                    "Accept" to "*/*",
                    "Origin" to "https://www.instagram.com",
                    "Referer" to "https://www.instagram.com/p/$shortcode/"
                )
                if (!cookie.isNullOrEmpty()) headers["Cookie"] = cookie

                val body = "lsd=AVqbxe3J_YA&doc_id=$docId&variables=$varsEncoded"
                val res = httpPostForm(ep, headers, body, timeoutMs = 8000) ?: continue
                if (res.code !in 200..299 || !res.body.trimStart().startsWith("{")) continue

                val data = JSONObject(res.body).optJSONObject("data") ?: continue
                val media = data.optJSONObject("xdt_shortcode_media")
                    ?: data.optJSONObject("shortcode_media")
                    ?: continue
                val cand = parseMediaObject(media, shortcode, "graphql")
                if (cand != null) return cand
            }
        }
        return null
    }

    private fun tryJsonEndpoint(shortcode: String, cookie: String?): Candidate? {
        val urls = listOf(
            "https://www.instagram.com/p/$shortcode/?__a=1&__d=dis",
            "https://www.instagram.com/reel/$shortcode/?__a=1&__d=dis"
        )
        for (url in urls) {
            for (appId in IG_APP_IDS) {
                val headers = mutableMapOf(
                    "User-Agent" to MOBILE_UA,
                    "Accept" to "application/json, text/plain, */*",
                    "X-IG-App-ID" to appId,
                    "X-ASBD-ID" to "129477"
                )
                if (!cookie.isNullOrEmpty()) headers["Cookie"] = cookie
                val res = httpGet(url, headers, timeoutMs = 8000) ?: continue
                if (res.code !in 200..299 || !res.body.trimStart().startsWith("{")) continue
                val json = JSONObject(res.body)
                val items = json.optJSONArray("items")
                val media = items?.optJSONObject(0)
                    ?: json.optJSONObject("graphql")?.optJSONObject("shortcode_media")
                    ?: continue
                val cand = parseMediaObject(media, shortcode, "json")
                if (cand != null) return cand
            }
        }
        return null
    }

    private fun tryEmbedExtraction(shortcode: String, cookie: String?): Candidate? {
        val urls = listOf(
            "https://www.instagram.com/p/$shortcode/embed/captioned/",
            "https://www.instagram.com/reel/$shortcode/embed/",
            "https://www.instagram.com/p/$shortcode/embed/"
        )
        var best: Candidate? = null
        for (embedUrl in urls) {
            val headers = mutableMapOf(
                "User-Agent" to DESKTOP_UA,
                "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                "Accept-Language" to "en-US,en;q=0.9",
                "Sec-Fetch-Mode" to "navigate"
            )
            if (!cookie.isNullOrEmpty()) headers["Cookie"] = cookie
            val res = httpGet(embedUrl, headers, timeoutMs = 9000) ?: continue
            if (res.code !in 200..299 || res.body.isEmpty() || res.body.contains("EmbedIsBroken")) continue

            val rich = tryParseEmbeddedSidecarJson(res.body, shortcode, "embed")
            if (rich != null) {
                best = pickBetter(best, rich)
                if (best.isComplete && best.mediaItems.isNotEmpty()) return best
            }

            val (items, thumb) = extractAllMediaFromHtml(res.body)
            if (items.isEmpty()) continue

            val authorMatch = Regex("<span class=[\"']UsernameText[\"'][^>]*>([^<]+)</span>", RegexOption.IGNORE_CASE).find(res.body)
                ?: Regex("\"username\":\"([A-Za-z0-9._]+)\"").find(res.body)
                ?: Regex("\\\\\"username\\\\\":\\\\\"([A-Za-z0-9._]+)\\\\\"").find(res.body)
            val author = authorMatch?.groupValues?.getOrNull(1)?.let { decodeHtmlEntities(it).removePrefix("@") }

            var title = if (!author.isNullOrEmpty()) "Post by @$author" else "Instagram $shortcode"
            val capMatch = Regex("<div class=[\"']Caption[\"'][^>]*>([\\s\\S]*?)</div>", RegexOption.IGNORE_CASE).find(res.body)
            if (capMatch != null) {
                val stripped = decodeHtmlEntities(capMatch.groupValues[1].replace(Regex("<[^>]+>"), " "))
                    .replace(Regex("\\s+"), " ").trim()
                if (stripped.isNotEmpty()) title = stripped.take(220)
            }

            best = pickBetter(best, Candidate(title, author, thumb, items, "embed", false))
        }
        return best
    }

    private fun tryPageExtraction(shortcode: String, normalizedUrl: String, cookie: String?): Candidate? {
        val urls = listOf(
            normalizedUrl,
            "https://www.instagram.com/p/$shortcode/",
            "https://www.instagram.com/reel/$shortcode/"
        ).distinct()
        val uas = listOf(FB_BOT_UA, TWITTER_BOT_UA, MOBILE_UA)

        var best: Candidate? = null
        for (target in urls) {
            for (ua in uas) {
                val headers = mutableMapOf(
                    "User-Agent" to ua,
                    "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
                    "Accept-Language" to "en-US,en;q=0.9"
                )
                if (!cookie.isNullOrEmpty()) headers["Cookie"] = cookie
                val res = httpGet(target, headers, timeoutMs = 8000) ?: continue
                if (res.code !in 200..299 || res.body.isEmpty()) continue

                val rich = tryParseEmbeddedSidecarJson(res.body, shortcode, "page")
                if (rich != null) {
                    best = pickBetter(best, rich)
                    if (best.isComplete && best.mediaItems.isNotEmpty()) return best
                }

                val (items, thumb) = extractAllMediaFromHtml(res.body)
                if (items.isEmpty()) continue

                val ogTitle = extractMetaContent(res.body, "og:title")
                val ogDesc = extractMetaContent(res.body, "og:description")
                val author = if (ogTitle != null && ogTitle.contains("on Instagram", ignoreCase = true)) {
                    ogTitle.split(Regex("\\s+on Instagram", RegexOption.IGNORE_CASE)).firstOrNull()?.trim()?.removePrefix("@")
                } else {
                    Regex("@([A-Za-z0-9._]+)").find(ogDesc.orEmpty())?.groupValues?.getOrNull(1)
                }
                val title = (ogTitle ?: ogDesc ?: "Instagram $shortcode")
                    .replace(Regex("\\s+"), " ").trim().take(220)

                best = pickBetter(best, Candidate(title, author, thumb, items, "page", false))
            }
        }
        return best
    }

    private fun tryProxyEmbeds(shortcode: String): Candidate? {
        val urls = listOf(
            "https://www.kkinstagram.com/p/$shortcode/",
            "https://www.kkinstagram.com/reel/$shortcode/",
            "https://www.vxinstagram.com/p/$shortcode/",
            "https://www.vxinstagram.com/reel/$shortcode/",
            "https://www.instagramez.com/p/$shortcode/",
            "https://www.instagramez.com/reel/$shortcode/"
        )
        var best: Candidate? = null
        for (proxyUrl in urls) {
            val res = httpGet(
                proxyUrl,
                mapOf(
                    "User-Agent" to DISCORD_BOT_UA,
                    "Accept" to "text/html,application/xhtml+xml,*/*"
                ),
                timeoutMs = 7000
            ) ?: continue
            if (res.code !in 200..299) continue

            if (res.contentType.startsWith("video/") && isAllowedMediaUrl(res.finalUrl)) {
                best = pickBetter(
                    best,
                    Candidate(
                        "Instagram $shortcode", null, null,
                        listOf(MediaItem(res.finalUrl, "video", "Video (MP4)")),
                        "proxy", false
                    )
                )
                continue
            }

            if (res.body.isEmpty()) continue
            val (items, thumb) = extractAllMediaFromHtml(res.body)
            if (items.isEmpty()) continue

            val ogTitle = extractMetaContent(res.body, "og:title")
            val ogDesc = extractMetaContent(res.body, "og:description")
            val title = (ogDesc ?: ogTitle ?: "Instagram $shortcode")
                .replace(Regex("\\s+"), " ").trim().take(220)
            val author = ogTitle?.removePrefix("@")?.split(Regex("\\s+"))?.firstOrNull()

            best = pickBetter(best, Candidate(title, author, thumb, items, "proxy", false))
            if (best.mediaItems.size > 1) return best
        }
        return best
    }

    /**
     * Stories/Highlights extraction — ONLY called for /stories/ links.
     * 1) Tries RapidAPI first when a key is saved (no Instagram login required).
     * 2) Falls back to optional on-device Instagram cookie if present.
     */
    private fun resolveStories(
        parsed: ParsedInstagramUrl,
        cookie: String?,
        rapidApiKey: String?,
        rapidApiHost: String
    ): ResolveResult {
        val cleanKey = rapidApiKey?.trim().orEmpty()
        var rapidApiError: String? = null
        if (cleanKey.isNotEmpty()) {
            val apiResult = tryRapidApiStories(parsed, cleanKey, rapidApiHost)
            if (apiResult is ResolveResult.Success) {
                return apiResult
            }
            if (apiResult is ResolveResult.Error) {
                rapidApiError = apiResult.message
            }
        }

        if (cookie.isNullOrEmpty() || !cookie.contains("sessionid=")) {
            if (!rapidApiError.isNullOrEmpty()) {
                return ResolveResult.Error(
                    rapidApiError,
                    isStoryAuthRequired = true
                )
            }
            return ResolveResult.Error(
                "To download Instagram Stories without logging in, tap \"Stories Key\" above and paste your free RapidAPI key. (Reels, Videos & Photos always work with no key or login!)",
                isStoryAuthRequired = true
            )
        }

        val username = parsed.storyUsername ?: return ResolveResult.Error("Invalid Story link.")
        val storyId = parsed.storyId

        // Highlights
        if (username.equals("highlights", ignoreCase = true) && !storyId.isNullOrEmpty()) {
            val reelIdsEncoded = URLEncoder.encode("highlight:$storyId", "UTF-8")
            val res = httpGet(
                "https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=$reelIdsEncoded",
                buildCookieHeaders(cookie, parsed.normalizedUrl)
            )
            if (res != null && res.code in 200..299 && res.body.trimStart().startsWith("{")) {
                val json = JSONObject(res.body)
                if (json.optBoolean("require_login", false)) {
                    return ResolveResult.Error(
                        "Your Instagram Story session expired. Tap \"Stories Login\" to sign in again.",
                        isStoryAuthRequired = true
                    )
                }
                val reelsMedia = json.optJSONArray("reels_media")
                val items = reelsMedia?.optJSONObject(0)?.optJSONArray("items")
                    ?: json.optJSONObject("reels")?.optJSONObject("highlight:$storyId")?.optJSONArray("items")
                if (items != null && items.length() > 0) {
                    val parsedItems = parseStoryItems(items, null)
                    if (parsedItems.isNotEmpty()) {
                        return ResolveResult.Success(
                            ResolveSuccess(
                                shortcode = storyId,
                                sourceUrl = parsed.normalizedUrl,
                                title = "Instagram Highlight ($storyId)",
                                author = null,
                                thumbnail = parsedItems.firstOrNull()?.thumbnail,
                                isVideo = parsedItems.any { it.isVideo },
                                mediaItems = parsedItems,
                                source = "stories"
                            )
                        )
                    }
                }
            }
            return ResolveResult.Error("Could not load this Highlight right now. Make sure it is public or you follow the account.")
        }

        // User Story: look up user ID first
        val userId = lookupUserId(username, cookie)
            ?: return ResolveResult.Error(
                "Could not look up @$username for Stories. Your Story session may have expired — tap \"Stories Login\" to refresh it.",
                isStoryAuthRequired = true
            )

        val res = httpGet(
            "https://www.instagram.com/api/v1/feed/user/$userId/story/",
            buildCookieHeaders(cookie, parsed.normalizedUrl)
        )
        if (res != null && res.code in 200..299 && res.body.trimStart().startsWith("{")) {
            val json = JSONObject(res.body)
            if (json.optBoolean("require_login", false)) {
                return ResolveResult.Error(
                    "Your Instagram Story session expired. Tap \"Stories Login\" to sign in again.",
                    isStoryAuthRequired = true
                )
            }
            val items = json.optJSONObject("reel")?.optJSONArray("items")
            if (items != null && items.length() > 0) {
                val parsedItems = parseStoryItems(items, storyId)
                if (parsedItems.isNotEmpty()) {
                    return ResolveResult.Success(
                        ResolveSuccess(
                            shortcode = storyId ?: username,
                            sourceUrl = parsed.normalizedUrl,
                            title = "Story by @$username",
                            author = username,
                            thumbnail = parsedItems.firstOrNull()?.thumbnail,
                            isVideo = parsedItems.any { it.isVideo },
                            mediaItems = parsedItems,
                            source = "stories"
                        )
                    )
                }
            }
            return ResolveResult.Error("No active stories found for @$username right now.")
        }

        return ResolveResult.Error(
            "Instagram rejected the Story request. Try refreshing your optional sign-in via \"Stories Login\".",
            isStoryAuthRequired = true
        )
    }

    private fun lookupUserId(username: String, cookie: String): String? {
        val headers = buildCookieHeaders(cookie, "https://www.instagram.com/$username/")
        val profileRes = httpGet(
            "https://www.instagram.com/api/v1/users/web_profile_info/?username=${URLEncoder.encode(username, "UTF-8")}",
            headers
        )
        if (profileRes != null && profileRes.code in 200..299 && profileRes.body.trimStart().startsWith("{")) {
            val id = JSONObject(profileRes.body).optJSONObject("data")?.optJSONObject("user")?.optString("id")
            if (!id.isNullOrEmpty() && Regex("^\\d+$").matches(id)) return id
        }

        val searchRes = httpGet(
            "https://www.instagram.com/web/search/topsearch/?context=blended&query=${URLEncoder.encode(username, "UTF-8")}",
            headers
        )
        if (searchRes != null && searchRes.code in 200..299 && searchRes.body.trimStart().startsWith("{")) {
            val users = JSONObject(searchRes.body).optJSONArray("users")
            if (users != null) {
                for (i in 0 until users.length()) {
                    val user = users.optJSONObject(i)?.optJSONObject("user") ?: continue
                    if (user.optString("username").equals(username, ignoreCase = true)) {
                        val pk = user.optString("pk")
                        if (Regex("^\\d+$").matches(pk)) return pk
                    }
                }
            }
        }
        return null
    }

    private fun parseStoryItems(items: JSONArray, targetStoryId: String?): List<MediaItem> {
        val out = mutableListOf<MediaItem>()
        for (i in 0 until items.length()) {
            val item = items.optJSONObject(i) ?: continue
            val pk = item.optString("pk")
            if (!targetStoryId.isNullOrEmpty() && pk != targetStoryId && !item.optString("id").startsWith("${targetStoryId}_")) {
                continue
            }
            val vid = pickBestCandidate(item.optJSONArray("video_versions"))
            val img = pickBestCandidate(item.optJSONObject("image_versions2")?.optJSONArray("candidates"))
            if (vid != null) {
                out.add(MediaItem(vid.url, "video", "Story ${i + 1} · Video", vid.width, vid.height, img?.url))
            } else if (img != null) {
                out.add(MediaItem(img.url, "image", "Story ${i + 1} · Photo", img.width, img.height, img.url))
            }
        }
        return dedupeMedia(out)
    }

    private data class BestMedia(val url: String, val width: Int?, val height: Int?)

    private fun pickBestCandidate(arr: JSONArray?): BestMedia? {
        if (arr == null || arr.length() == 0) return null
        var best: BestMedia? = null
        var bestArea = -1L
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val u = obj.optString("url")
            if (u.isEmpty() || !isAllowedMediaUrl(u)) continue
            val w = if (obj.has("width") && !obj.isNull("width")) obj.optInt("width") else null
            val h = if (obj.has("height") && !obj.isNull("height")) obj.optInt("height") else null
            val area = (w?.toLong() ?: 0L) * (h?.toLong() ?: 0L)
            if (best == null || area > bestArea) {
                best = BestMedia(u, w, h)
                bestArea = area
            }
        }
        return best
    }

    private fun parseMediaObject(media: JSONObject, shortcode: String, source: String): Candidate? {
        val owner = media.optJSONObject("owner")
        val user = media.optJSONObject("user")
        val author = owner?.optString("username")?.takeIf { it.isNotEmpty() }
            ?: user?.optString("username")?.takeIf { it.isNotEmpty() }

        val captionEdges = media.optJSONObject("edge_media_to_caption")?.optJSONArray("edges")
        val firstCaption = captionEdges?.optJSONObject(0)?.optJSONObject("node")?.optString("text")?.takeIf { it.isNotEmpty() }
            ?: media.optJSONObject("caption")?.optString("text")?.takeIf { it.isNotEmpty() }

        val title = (firstCaption ?: if (!author.isNullOrEmpty()) "Post by @$author" else "Instagram $shortcode")
            .replace(Regex("\\s+"), " ").trim().take(220)

        val imgCandidates = media.optJSONObject("image_versions2")?.optJSONArray("candidates")
        val displayResources = media.optJSONArray("display_resources")?.let { resArr ->
            JSONArray().apply {
                for (i in 0 until resArr.length()) {
                    val r = resArr.optJSONObject(i) ?: continue
                    put(JSONObject().put("url", r.optString("src")).put("width", r.optInt("config_width")).put("height", r.optInt("config_height")))
                }
            }
        }
        val bestRootImg = pickBestCandidate(imgCandidates)
            ?: pickBestCandidate(displayResources)
            ?: media.optString("display_url").takeIf { isAllowedMediaUrl(it) }?.let { BestMedia(it, null, null) }
            ?: media.optString("thumbnail_src").takeIf { isAllowedMediaUrl(it) }?.let { BestMedia(it, null, null) }

        val thumbnail = bestRootImg?.url

        // Carousel via edge_sidecar_to_children
        val sidecarEdges = media.optJSONObject("edge_sidecar_to_children")?.optJSONArray("edges")
        if (sidecarEdges != null && sidecarEdges.length() > 0) {
            val items = mutableListOf<MediaItem>()
            for (i in 0 until sidecarEdges.length()) {
                val node = sidecarEdges.optJSONObject(i)?.optJSONObject("node") ?: continue
                val slideNum = i + 1
                val nodeImg = pickBestCandidate(node.optJSONObject("image_versions2")?.optJSONArray("candidates"))
                    ?: node.optString("display_url").takeIf { isAllowedMediaUrl(it) }?.let { BestMedia(it, null, null) }
                val nodeVid = pickBestCandidate(node.optJSONArray("video_versions"))
                    ?: node.optString("video_url").takeIf { isAllowedMediaUrl(it) }?.let { BestMedia(it, null, null) }
                if (nodeVid != null) {
                    items.add(MediaItem(nodeVid.url, "video", "Slide $slideNum · Video", nodeVid.width, nodeVid.height, nodeImg?.url))
                } else if (nodeImg != null) {
                    items.add(MediaItem(nodeImg.url, "image", "Slide $slideNum · Photo", nodeImg.width, nodeImg.height, nodeImg.url))
                }
            }
            val deduped = dedupeMedia(items)
            if (deduped.isNotEmpty()) {
                return Candidate(title, author, thumbnail ?: deduped.first().thumbnail, deduped, source, true)
            }
        }

        // Carousel via carousel_media
        val carousel = media.optJSONArray("carousel_media")
        if (carousel != null && carousel.length() > 0) {
            val items = mutableListOf<MediaItem>()
            for (i in 0 until carousel.length()) {
                val slide = carousel.optJSONObject(i) ?: continue
                val slideNum = i + 1
                val slideVid = pickBestCandidate(slide.optJSONArray("video_versions"))
                val slideImg = pickBestCandidate(slide.optJSONObject("image_versions2")?.optJSONArray("candidates"))
                if (slideVid != null) {
                    items.add(MediaItem(slideVid.url, "video", "Slide $slideNum · Video", slideVid.width, slideVid.height, slideImg?.url))
                } else if (slideImg != null) {
                    items.add(MediaItem(slideImg.url, "image", "Slide $slideNum · Photo", slideImg.width, slideImg.height, slideImg.url))
                }
            }
            val deduped = dedupeMedia(items)
            if (deduped.isNotEmpty()) {
                return Candidate(title, author, thumbnail ?: deduped.first().thumbnail, deduped, source, true)
            }
        }

        // Single video
        val bestVid = pickBestCandidate(media.optJSONArray("video_versions"))
            ?: media.optString("video_url").takeIf { isAllowedMediaUrl(it) }?.let { u ->
                val dims = media.optJSONObject("dimensions")
                BestMedia(u, dims?.optInt("width"), dims?.optInt("height"))
            }
        if (bestVid != null) {
            val label = if ((bestVid.height ?: 0) > 0) "${bestVid.height}p MP4" else "HD Video (MP4)"
            return Candidate(
                title, author, thumbnail,
                listOf(MediaItem(bestVid.url, "video", label, bestVid.width, bestVid.height, thumbnail)),
                source, true
            )
        }

        // Single photo
        if (bestRootImg != null) {
            return Candidate(
                title, author, bestRootImg.url,
                listOf(MediaItem(bestRootImg.url, "image", "Photo (JPG)", bestRootImg.width, bestRootImg.height, bestRootImg.url)),
                source, true
            )
        }

        return null
    }

    private fun tryParseEmbeddedSidecarJson(html: String, shortcode: String, source: String): Candidate? {
        var best: Candidate? = null

        // 1. contextJSON inside /embed/captioned/
        val contextKey = "\"contextJSON\":"
        var searchPos = 0
        while (true) {
            val idx = html.indexOf(contextKey, searchPos)
            if (idx == -1) break
            searchPos = idx + contextKey.length
            var offset = searchPos
            while (offset < html.length && html[offset].isWhitespace()) offset++
            if (offset < html.length && html[offset] == '"') {
                val decoded = extractJsonStringLiteral(html, offset)
                if (!decoded.isNullOrEmpty() && decoded.startsWith("{")) {
                    try {
                        val ctx = JSONObject(decoded)
                        val gql = ctx.optJSONObject("gql_data")
                        val media = gql?.optJSONObject("shortcode_media")
                            ?: gql?.optJSONObject("xdt_shortcode_media")
                            ?: ctx.optJSONObject("shortcode_media")
                            ?: ctx.optJSONObject("xdt_shortcode_media")
                        if (media != null) {
                            val cand = parseMediaObject(media, shortcode, source)
                            if (cand != null) {
                                best = pickBetter(best, cand)
                                if (best.mediaItems.size > 1) return best
                            }
                        }
                    } catch (_: Throwable) {
                        // continue
                    }
                }
            }
        }

        // 2. shortcode_media / xdt_shortcode_media
        val keys = listOf(
            "\"shortcode_media\":", "\"xdt_shortcode_media\":",
            "\\\"shortcode_media\\\":", "\\\"xdt_shortcode_media\\\":"
        )
        for (key in keys) {
            var pos = 0
            while (true) {
                val idx = html.indexOf(key, pos)
                if (idx == -1) break
                pos = idx + key.length
                val endIdx = minOf(html.length, pos + 450_000)
                var slice = html.substring(pos, endIdx)
                if (key.startsWith("\\\"")) {
                    val unescaped = extractJsonStringLiteral("\"$slice", 0)
                    slice = unescaped ?: slice.replace("\\\"", "\"").replace("\\\\", "\\")
                }
                val trimmed = slice.trimStart()
                if (!trimmed.startsWith("{")) continue
                val balanced = extractBalancedJson(trimmed, 0, '{', '}') ?: continue
                try {
                    val obj = JSONObject(balanced)
                    val cand = parseMediaObject(obj, shortcode, source)
                    if (cand != null) {
                        best = pickBetter(best, cand)
                        if (best.mediaItems.size > 1) return best
                    }
                } catch (_: Throwable) {
                    // continue
                }
            }
        }
        return best
    }

    private fun extractBalancedJson(text: String, startIdx: Int, open: Char, close: Char, maxLen: Int = 500_000): String? {
        if (startIdx >= text.length || text[startIdx] != open) return null
        var depth = 0
        var inStr = false
        var esc = false
        val limit = minOf(text.length, startIdx + maxLen)
        for (i in startIdx until limit) {
            val ch = text[i]
            if (esc) { esc = false; continue }
            if (ch == '\\') { esc = true; continue }
            if (ch == '"') { inStr = !inStr; continue }
            if (inStr) continue
            if (ch == open) depth++
            if (ch == close) {
                depth--
                if (depth == 0) return text.substring(startIdx, i + 1)
            }
        }
        return null
    }

    private fun extractJsonStringLiteral(text: String, startIdx: Int, maxLen: Int = 500_000): String? {
        if (startIdx >= text.length || text[startIdx] != '"') return null
        var esc = false
        val limit = minOf(text.length, startIdx + maxLen)
        for (i in (startIdx + 1) until limit) {
            val ch = text[i]
            if (esc) { esc = false; continue }
            if (ch == '\\') { esc = true; continue }
            if (ch == '"') {
                return try {
                    JSONArray("[${text.substring(startIdx, i + 1)}]").getString(0)
                } catch (_: Throwable) {
                    null
                }
            }
        }
        return null
    }

    private fun extractMetaContents(html: String, property: String): List<String> {
        val esc = Regex.escape(property)
        val out = linkedSetOf<String>()
        val patterns = listOf(
            Regex("<meta[^>]+(?:property|name)=[\"']$esc[\"'][^>]+content=[\"']([^\"']+)[\"']", RegexOption.IGNORE_CASE),
            Regex("<meta[^>]+content=[\"']([^\"']+)[\"'][^>]+(?:property|name)=[\"']$esc[\"']", RegexOption.IGNORE_CASE)
        )
        for (p in patterns) {
            for (m in p.findAll(html)) {
                val v = m.groupValues.getOrNull(1)
                if (!v.isNullOrEmpty()) out.add(decodeHtmlEntities(v))
            }
        }
        return out.toList()
    }

    private fun extractMetaContent(html: String, property: String): String? =
        extractMetaContents(html, property).firstOrNull()

    private fun extractAllMediaFromHtml(html: String): Pair<List<MediaItem>, String?> {
        val videos = mutableListOf<MediaItem>()
        val images = mutableListOf<MediaItem>()

        for (ogVid in extractMetaContents(html, "og:video:secure_url") + extractMetaContents(html, "og:video")) {
            if (isAllowedMediaUrl(ogVid) && !ogVid.endsWith(".m3u8")) {
                videos.add(MediaItem(ogVid, "video", "Video (MP4)"))
            }
        }
        for (m in Regex("<video[^>]+src=[\"']([^\"']+)[\"']", RegexOption.IGNORE_CASE).findAll(html)) {
            val src = decodeHtmlEntities(m.groupValues[1])
            if (isAllowedMediaUrl(src)) videos.add(MediaItem(src, "video", "Video (MP4)"))
        }
        for (m in Regex("<source[^>]+src=[\"']([^\"']+)[\"'][^>]*type=[\"']video/[^\"']+[\"']", RegexOption.IGNORE_CASE).findAll(html)) {
            val src = decodeHtmlEntities(m.groupValues[1])
            if (isAllowedMediaUrl(src)) videos.add(MediaItem(src, "video", "Video (MP4)"))
        }

        val videoPatterns = listOf(
            Regex("\"video_url\":\"((?:\\\\.|[^\"\\\\])+)\""),
            Regex("\\\\\"video_url\\\\\":\\\\\"((?:\\\\.|[^\"\\\\])+)\\\\\""),
            Regex("\"video_versions\":\\[\\{[^}]*\"url\":\"((?:\\\\.|[^\"\\\\])+)\"")
        )
        for (p in videoPatterns) {
            for (m in p.findAll(html)) {
                var decoded = decodeEscapedUrl(m.groupValues[1])
                if (decoded.contains("\\")) decoded = decodeEscapedUrl(decoded)
                if (isAllowedMediaUrl(decoded) && !decoded.endsWith(".m3u8")) {
                    videos.add(MediaItem(decoded, "video", "HD Video (MP4)"))
                }
            }
        }

        val ogImages = extractMetaContents(html, "og:image:secure_url") +
            extractMetaContents(html, "og:image") +
            extractMetaContents(html, "twitter:image") +
            extractMetaContents(html, "twitter:image:src")
        for (ogImg in ogImages) {
            if (isAllowedMediaUrl(ogImg)) images.add(MediaItem(ogImg, "image", "Photo (JPG)", thumbnail = ogImg))
        }
        for (m in Regex("<img[^>]+class=[\"'][^\"']*EmbeddedMediaImage[^\"']*[\"'][^>]+src=[\"']([^\"']+)[\"']", RegexOption.IGNORE_CASE).findAll(html)) {
            val src = decodeHtmlEntities(m.groupValues[1])
            if (isAllowedMediaUrl(src)) images.add(MediaItem(src, "image", "Photo (JPG)", thumbnail = src))
        }

        val dedupedVideos = dedupeMedia(videos)
        val dedupedImages = dedupeMedia(images)

        if (dedupedVideos.isNotEmpty() && dedupedImages.size <= 1) {
            val poster = dedupedImages.firstOrNull()?.url
            return dedupedVideos.mapIndexed { idx, v ->
                v.copy(
                    label = if (dedupedVideos.size > 1) "Video ${idx + 1}" else "HD Video (MP4)",
                    thumbnail = poster
                )
            } to poster
        }

        val combined = dedupeMedia(dedupedVideos + dedupedImages)
        return combined.mapIndexed { idx, item ->
            item.copy(
                label = if (combined.size > 1) {
                    if (item.isVideo) "Video ${idx + 1}" else "Photo ${idx + 1}"
                } else item.label
            )
        } to dedupedImages.firstOrNull()?.url
    }

    private fun dedupeMedia(items: List<MediaItem>): List<MediaItem> {
        val seen = mutableSetOf<String>()
        val out = mutableListOf<MediaItem>()
        for (item in items) {
            if (item.url.isEmpty() || !isAllowedMediaUrl(item.url)) continue
            val key = "${item.url.substringBefore('?')}:${item.type}"
            if (seen.add(key)) out.add(item)
        }
        return out
    }

    private fun decodeEscapedUrl(raw: String): String {
        return try {
            JSONArray("[\"${raw.replace("\"", "\\\"")}\"]").getString(0)
        } catch (_: Throwable) {
            raw.replace("\\u0026", "&")
                .replace("\\u0025", "%")
                .replace("\\u003d", "=")
                .replace("\\u003D", "=")
                .replace("\\/", "/")
                .replace("&amp;", "&")
        }
    }

    private fun tryRapidApiStories(
        parsed: ParsedInstagramUrl,
        apiKey: String,
        rawHost: String
    ): ResolveResult {
        val host = rawHost.trim()
            .removePrefix("https://")
            .removePrefix("http://")
            .trimEnd('/')
            .ifEmpty { SessionStore.DEFAULT_RAPIDAPI_HOST }

        val encodedUrl = URLEncoder.encode(parsed.normalizedUrl, "UTF-8")
        val encodedUser = parsed.storyUsername?.let { URLEncoder.encode(it, "UTF-8") }

        val endpoints = buildList {
            add("https://$host/convert?url=$encodedUrl")
            add("https://$host/index?url=$encodedUrl")
            add("https://$host/?url=$encodedUrl")
            add("https://$host/v1/stories?url=$encodedUrl")
            if (!encodedUser.isNullOrEmpty() && !parsed.storyUsername.equals("highlights", ignoreCase = true)) {
                add("https://$host/v1/stories?username_or_id_or_url=$encodedUser")
                add("https://$host/api/stories?username=$encodedUser")
            }
        }

        val headers = mapOf(
            "X-RapidAPI-Key" to apiKey,
            "X-RapidAPI-Host" to host,
            "Accept" to "application/json",
            "User-Agent" to DESKTOP_UA
        )

        var lastStatus = 0
        var lastSnippet = ""

        for (endpoint in endpoints) {
            val res = httpGet(endpoint, headers, timeoutMs = 15000) ?: continue
            lastStatus = res.code
            val trimmed = res.body.trim()
            if (trimmed.isEmpty()) continue
            lastSnippet = trimmed.take(120)

            if (res.code == 401 || res.code == 403) {
                return ResolveResult.Error(
                    "RapidAPI rejected your key or subscription (HTTP ${res.code}). Make sure you subscribed to the API on RapidAPI and pasted the exact key + host."
                )
            }
            if (res.code == 429) {
                return ResolveResult.Error(
                    "RapidAPI rate limit reached (HTTP 429). Wait a moment or check your RapidAPI quota."
                )
            }
            if (res.code !in 200..299) continue
            if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) continue

            try {
                val items = mutableListOf<MediaItem>()
                var thumb: String? = null
                val parsedJson = if (trimmed.startsWith("[")) JSONArray(trimmed) else JSONObject(trimmed)
                collectMediaFromRapidApiJson(parsedJson, items) { foundThumb ->
                    if (thumb == null) thumb = foundThumb
                }

                val deduped = dedupeMedia(items)
                if (deduped.isNotEmpty()) {
                    val labeled = deduped.mapIndexed { idx, item ->
                        item.copy(
                            label = if (deduped.size > 1) {
                                if (item.isVideo) "Story ${idx + 1} · Video" else "Story ${idx + 1} · Photo"
                            } else {
                                if (item.isVideo) "Story Video (MP4)" else "Story Photo (JPG)"
                            },
                            thumbnail = item.thumbnail ?: thumb
                        )
                    }
                    val author = parsed.storyUsername?.takeUnless { it.equals("highlights", ignoreCase = true) }
                    return ResolveResult.Success(
                        ResolveSuccess(
                            shortcode = parsed.shortcode ?: parsed.storyUsername ?: "story",
                            sourceUrl = parsed.normalizedUrl,
                            title = if (!author.isNullOrEmpty()) "Story by @$author" else "Instagram Story",
                            author = author,
                            thumbnail = thumb ?: labeled.firstOrNull()?.thumbnail,
                            isVideo = labeled.any { it.isVideo },
                            mediaItems = labeled,
                            source = "stories"
                        )
                    )
                }
            } catch (_: Throwable) {
                // Try next endpoint pattern
            }
        }

        val hint = when {
            lastStatus == 0 -> "No response from $host. Check your internet connection and RapidAPI Host."
            lastStatus == 404 -> "Endpoint not found on $host (HTTP 404). Make sure your RapidAPI Host matches the API you subscribed to."
            lastSnippet.isNotEmpty() -> "RapidAPI ($host) returned no downloadable story media (HTTP $lastStatus)."
            else -> "Could not fetch this Story via RapidAPI (HTTP $lastStatus)."
        }
        return ResolveResult.Error(hint)
    }

    private fun collectMediaFromRapidApiJson(
        node: Any?,
        out: MutableList<MediaItem>,
        onThumb: (String) -> Unit
    ) {
        when (node) {
            is JSONArray -> {
                for (i in 0 until node.length()) {
                    collectMediaFromRapidApiJson(node.opt(i), out, onThumb)
                }
            }
            is JSONObject -> {
                val thumbUrl = node.optString("thumb").ifEmpty {
                    node.optString("thumbnail").ifEmpty { node.optString("thumbnail_url") }
                }
                if (thumbUrl.isNotEmpty() && isAllowedMediaUrl(thumbUrl)) {
                    onThumb(thumbUrl)
                }

                // Standard Instagram v1 structures inside RapidAPI payloads
                val vidVersions = node.optJSONArray("video_versions")
                val bestVid = pickBestCandidate(vidVersions)
                val imgCandidates = node.optJSONObject("image_versions2")?.optJSONArray("candidates")
                val bestImg = pickBestCandidate(imgCandidates)
                if (bestVid != null) {
                    out.add(MediaItem(bestVid.url, "video", "Story Video (MP4)", bestVid.width, bestVid.height, bestImg?.url ?: thumbUrl.takeIf { isAllowedMediaUrl(it) }))
                    return
                }
                if (bestImg != null && node.has("media_type") && node.optInt("media_type") == 1) {
                    out.add(MediaItem(bestImg.url, "image", "Story Photo (JPG)", bestImg.width, bestImg.height, bestImg.url))
                    return
                }

                // Common flat fields returned by RapidAPI Instagram Downloader APIs
                val typeHint = node.optString("type").lowercase()
                val directVideo = node.optString("video_url").ifEmpty { node.optString("video") }
                if (directVideo.startsWith("https://") && isAllowedMediaUrl(directVideo)) {
                    out.add(MediaItem(directVideo, "video", "Story Video (MP4)", thumbnail = thumbUrl.takeIf { isAllowedMediaUrl(it) }))
                }

                val genericUrl = node.optString("download_url")
                    .ifEmpty { node.optString("url") }
                    .ifEmpty { node.optString("link") }
                if (genericUrl.startsWith("https://") && isAllowedMediaUrl(genericUrl)) {
                    val isVid = typeHint.contains("video") ||
                        genericUrl.contains(".mp4", ignoreCase = true) ||
                        genericUrl.contains("mime_type=video", ignoreCase = true)
                    val isImg = typeHint.contains("image") || typeHint.contains("photo") ||
                        genericUrl.contains(".jpg", ignoreCase = true) ||
                        genericUrl.contains(".jpeg", ignoreCase = true) ||
                        genericUrl.contains(".webp", ignoreCase = true)
                    if (isVid) {
                        out.add(MediaItem(genericUrl, "video", "Story Video (MP4)", thumbnail = thumbUrl.takeIf { isAllowedMediaUrl(it) }))
                    } else if (isImg) {
                        out.add(MediaItem(genericUrl, "image", "Story Photo (JPG)", thumbnail = genericUrl))
                    }
                }

                // Recurse into nested keys
                val recurseKeys = listOf("data", "result", "results", "media", "items", "stories", "reel", "response", "url_list")
                for (key in recurseKeys) {
                    if (node.has(key)) {
                        collectMediaFromRapidApiJson(node.opt(key), out, onThumb)
                    }
                }
            }
            is String -> {
                if (node.startsWith("https://") && isAllowedMediaUrl(node)) {
                    val isVid = node.contains(".mp4", ignoreCase = true)
                    out.add(
                        MediaItem(
                            node,
                            if (isVid) "video" else "image",
                            if (isVid) "Story Video (MP4)" else "Story Photo (JPG)",
                            thumbnail = if (!isVid) node else null
                        )
                    )
                }
            }
        }
    }

    private fun decodeHtmlEntities(input: String): String {
        return input
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&#x27;", "'")
            .replace("&#x2F;", "/")
    }
}
