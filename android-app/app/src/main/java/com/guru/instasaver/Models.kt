package com.guru.instasaver

data class MediaItem(
    val url: String,
    val type: String, // "video" or "image"
    val label: String,
    val width: Int? = null,
    val height: Int? = null,
    val thumbnail: String? = null
) {
    val isVideo: Boolean get() = type == "video"
}

data class ResolveSuccess(
    val shortcode: String,
    val sourceUrl: String,
    val title: String,
    val author: String?,
    val thumbnail: String?,
    val isVideo: Boolean,
    val mediaItems: List<MediaItem>,
    val source: String
)

sealed class ResolveResult {
    data class Success(val data: ResolveSuccess) : ResolveResult()
    data class Error(
        val message: String,
        val isStoryAuthRequired: Boolean = false
    ) : ResolveResult()
}

data class ParsedInstagramUrl(
    val shortcode: String?,
    val normalizedUrl: String,
    val kind: String, // "reel", "p", "tv", "share", "story"
    val needsRedirect: Boolean,
    val storyUsername: String? = null,
    val storyId: String? = null
)

data class HistoryEntry(
    val shortcode: String,
    val sourceUrl: String,
    val title: String,
    val author: String?,
    val isVideo: Boolean,
    val itemCount: Int,
    val savedAtMs: Long
)
