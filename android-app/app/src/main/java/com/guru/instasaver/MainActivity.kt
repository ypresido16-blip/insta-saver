package com.guru.instasaver

import android.app.AlertDialog
import android.app.DownloadManager
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.text.Editable
import android.text.TextWatcher
import android.util.LruCache
import android.view.LayoutInflater
import android.view.View
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors

class MainActivity : AppCompatActivity() {

    private lateinit var etUrl: EditText
    private lateinit var btnPaste: TextView
    private lateinit var btnClear: TextView
    private lateinit var btnDownload: TextView
    private lateinit var btnStoriesAuth: TextView
    private lateinit var loadingContainer: LinearLayout
    private lateinit var errorCard: LinearLayout
    private lateinit var tvErrorMessage: TextView
    private lateinit var btnErrorSignIn: TextView
    private lateinit var resultCard: LinearLayout
    private lateinit var tvResultAuthor: TextView
    private lateinit var tvResultTitle: TextView
    private lateinit var btnCopyCaption: TextView
    private lateinit var btnCloseResult: TextView
    private lateinit var tvOptionsLabel: TextView
    private lateinit var btnSelectAll: TextView
    private lateinit var mediaItemsContainer: LinearLayout
    private lateinit var btnDownloadSelected: TextView
    private lateinit var historyHeader: LinearLayout
    private lateinit var btnClearHistory: TextView
    private lateinit var historyContainer: LinearLayout

    private lateinit var sessionStore: SessionStore
    private val executor = Executors.newFixedThreadPool(4)
    private val imageCache = LruCache<String, Bitmap>(24)

    private var currentResult: ResolveSuccess? = null
    private val selectedIndices = linkedSetOf<Int>()
    private val history = mutableListOf<HistoryEntry>()

    private val signInLauncher = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult()
    ) {
        updateAuthPill()
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        val rootMain = findViewById<View>(R.id.rootMain)
        ViewCompat.setOnApplyWindowInsetsListener(rootMain) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        sessionStore = SessionStore(this)
        bindViews()
        setupListeners()
        loadHistory()
        renderHistory()
        updateAuthPill()

        // Handle Instagram Share Sheet link if app was launched via Share
        handleShareIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleShareIntent(intent)
    }

    private fun bindViews() {
        etUrl = findViewById(R.id.etUrl)
        btnPaste = findViewById(R.id.btnPaste)
        btnClear = findViewById(R.id.btnClear)
        btnDownload = findViewById(R.id.btnDownload)
        btnStoriesAuth = findViewById(R.id.btnStoriesAuth)
        loadingContainer = findViewById(R.id.loadingContainer)
        errorCard = findViewById(R.id.errorCard)
        tvErrorMessage = findViewById(R.id.tvErrorMessage)
        btnErrorSignIn = findViewById(R.id.btnErrorSignIn)
        resultCard = findViewById(R.id.resultCard)
        tvResultAuthor = findViewById(R.id.tvResultAuthor)
        tvResultTitle = findViewById(R.id.tvResultTitle)
        btnCopyCaption = findViewById(R.id.btnCopyCaption)
        btnCloseResult = findViewById(R.id.btnCloseResult)
        tvOptionsLabel = findViewById(R.id.tvOptionsLabel)
        btnSelectAll = findViewById(R.id.btnSelectAll)
        mediaItemsContainer = findViewById(R.id.mediaItemsContainer)
        btnDownloadSelected = findViewById(R.id.btnDownloadSelected)
        historyHeader = findViewById(R.id.historyHeader)
        btnClearHistory = findViewById(R.id.btnClearHistory)
        historyContainer = findViewById(R.id.historyContainer)
    }

    private fun setupListeners() {
        etUrl.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, start: Int, count: Int, after: Int) {}
            override fun onTextChanged(s: CharSequence?, start: Int, before: Int, count: Int) {
                val hasText = !s.isNullOrEmpty()
                btnClear.visibility = if (hasText) View.VISIBLE else View.GONE
                btnPaste.visibility = if (hasText) View.GONE else View.VISIBLE
            }
            override fun afterTextChanged(s: Editable?) {}
        })

        etUrl.setOnEditorActionListener { _, actionId, _ ->
            if (actionId == EditorInfo.IME_ACTION_GO || actionId == EditorInfo.IME_ACTION_DONE) {
                resolveUrl(etUrl.text.toString())
                true
            } else false
        }

        btnPaste.setOnClickListener {
            val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            val clipText = cb.primaryClip?.getItemAt(0)?.coerceToText(this)?.toString().orEmpty()
            if (clipText.isNotEmpty()) {
                val cleaned = InstagramExtractor.extractInstagramUrlFromText(clipText)
                etUrl.setText(cleaned)
                etUrl.setSelection(cleaned.length)
                hideError()
            } else {
                Toast.makeText(this, "Clipboard is empty", Toast.LENGTH_SHORT).show()
            }
        }

        btnClear.setOnClickListener {
            etUrl.setText("")
            hideError()
            etUrl.requestFocus()
        }

        btnDownload.setOnClickListener {
            resolveUrl(etUrl.text.toString())
        }

        btnStoriesAuth.setOnClickListener {
            showStoriesSetupDialog()
        }

        btnErrorSignIn.setOnClickListener {
            showStoriesSetupDialog()
        }

        btnCloseResult.setOnClickListener {
            currentResult = null
            selectedIndices.clear()
            resultCard.visibility = View.GONE
        }

        btnCopyCaption.setOnClickListener {
            val title = currentResult?.title ?: return@setOnClickListener
            val cb = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cb.setPrimaryClip(ClipData.newPlainText("Instagram Caption", title))
            Toast.makeText(this, "Caption copied", Toast.LENGTH_SHORT).show()
        }

        btnSelectAll.setOnClickListener {
            val items = currentResult?.mediaItems ?: return@setOnClickListener
            if (selectedIndices.size == items.size) {
                selectedIndices.clear()
            } else {
                selectedIndices.addAll(items.indices)
            }
            renderMediaOptions()
        }

        btnDownloadSelected.setOnClickListener {
            val res = currentResult ?: return@setOnClickListener
            if (selectedIndices.isEmpty()) {
                Toast.makeText(this, "Select at least one item", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            var count = 0
            for (idx in selectedIndices.sorted()) {
                val item = res.mediaItems.getOrNull(idx) ?: continue
                enqueueDownload(res, item, idx)
                count++
            }
            Toast.makeText(
                this,
                "Downloading $count file${if (count == 1) "" else "s"} to Downloads/GuruInstaSaver",
                Toast.LENGTH_LONG
            ).show()
        }

        btnClearHistory.setOnClickListener {
            history.clear()
            saveHistory()
            renderHistory()
        }
    }

    private fun handleShareIntent(intent: Intent?) {
        if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
            val url = InstagramExtractor.extractInstagramUrlFromText(sharedText)
            if (url.isNotEmpty()) {
                etUrl.setText(url)
                etUrl.setSelection(url.length)
                resolveUrl(url)
            }
        }
    }

    private fun showStoriesSetupDialog() {
        val pad = (16 * resources.displayMetrics.density).toInt()
        val container = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad / 2, pad, 0)
        }

        val info = TextView(this).apply {
            text = "Paste your free RapidAPI key to download Instagram Stories with no login required. (Reels, Videos & Photos always work without any key.)"
            textSize = 12f
            setPadding(0, 0, 0, pad / 2)
        }
        container.addView(info)

        val keyLabel = TextView(this).apply {
            text = "X-RapidAPI-Key"
            textSize = 12f
        }
        container.addView(keyLabel)

        val etKey = EditText(this).apply {
            hint = "Paste RapidAPI Key here"
            setText(sessionStore.getRapidApiKey().orEmpty())
            setSingleLine(true)
        }
        container.addView(etKey)

        val hostLabel = TextView(this).apply {
            text = "X-RapidAPI-Host"
            textSize = 12f
            setPadding(0, pad / 2, 0, 0)
        }
        container.addView(hostLabel)

        val etHost = EditText(this).apply {
            hint = SessionStore.DEFAULT_RAPIDAPI_HOST
            setText(sessionStore.getRapidApiHost())
            setSingleLine(true)
        }
        container.addView(etHost)

        val builder = AlertDialog.Builder(this)
            .setTitle("Stories RapidAPI Setup")
            .setView(container)
            .setPositiveButton("Save Key") { _, _ ->
                val key = etKey.text.toString().trim()
                val host = etHost.text.toString().trim()
                if (key.isEmpty()) {
                    sessionStore.clearRapidApi()
                    Toast.makeText(this, "RapidAPI key cleared", Toast.LENGTH_SHORT).show()
                } else {
                    sessionStore.saveRapidApi(key, host)
                    Toast.makeText(this, "RapidAPI key saved on this phone!", Toast.LENGTH_SHORT).show()
                }
                updateAuthPill()
            }
            .setNeutralButton("IG Login") { _, _ ->
                signInLauncher.launch(Intent(this, SignInActivity::class.java))
            }

        if (sessionStore.hasRapidApiKey()) {
            builder.setNegativeButton("Clear Key") { _, _ ->
                sessionStore.clearRapidApi()
                updateAuthPill()
                Toast.makeText(this, "RapidAPI key cleared", Toast.LENGTH_SHORT).show()
            }
        } else {
            builder.setNegativeButton("Cancel", null)
        }

        builder.show()
    }

    private fun updateAuthPill() {
        when {
            sessionStore.hasRapidApiKey() -> {
                btnStoriesAuth.text = "Stories ✓"
                btnStoriesAuth.setBackgroundResource(R.drawable.bg_pill_success)
                btnStoriesAuth.setTextColor(getColor(R.color.success))
            }
            sessionStore.hasSession() -> {
                btnStoriesAuth.text = "Stories ✓"
                btnStoriesAuth.setBackgroundResource(R.drawable.bg_pill_success)
                btnStoriesAuth.setTextColor(getColor(R.color.success))
            }
            else -> {
                btnStoriesAuth.text = "Stories Key"
                btnStoriesAuth.setBackgroundResource(R.drawable.bg_pill_subtle)
                btnStoriesAuth.setTextColor(getColor(R.color.ink_muted))
            }
        }
    }

    private fun resolveUrl(raw: String) {
        val cleaned = raw.trim()
        if (cleaned.isEmpty()) {
            showError("Paste an Instagram link first.", false)
            return
        }

        hideKeyboard()
        hideError()
        resultCard.visibility = View.GONE
        loadingContainer.visibility = View.VISIBLE
        btnDownload.isEnabled = false
        btnDownload.alpha = 0.6f

        val optionalCookie = sessionStore.getCookie()
        val rapidApiKey = sessionStore.getRapidApiKey()
        val rapidApiHost = sessionStore.getRapidApiHost()
        executor.execute {
            val result = InstagramExtractor.resolve(cleaned, optionalCookie, rapidApiKey, rapidApiHost)
            runOnUiThread {
                loadingContainer.visibility = View.GONE
                btnDownload.isEnabled = true
                btnDownload.alpha = 1f

                when (result) {
                    is ResolveResult.Error -> {
                        showError(result.message, result.isStoryAuthRequired)
                    }
                    is ResolveResult.Success -> {
                        currentResult = result.data
                        selectedIndices.clear()
                        selectedIndices.addAll(result.data.mediaItems.indices)
                        addHistory(result.data)
                        renderResult(result.data)
                    }
                }
            }
        }
    }

    private fun showError(msg: String, showSignInButton: Boolean) {
        tvErrorMessage.text = msg
        btnErrorSignIn.visibility = if (showSignInButton) View.VISIBLE else View.GONE
        errorCard.visibility = View.VISIBLE
    }

    private fun hideError() {
        errorCard.visibility = View.GONE
        btnErrorSignIn.visibility = View.GONE
    }

    private fun renderResult(data: ResolveSuccess) {
        tvResultAuthor.text = if (!data.author.isNullOrEmpty()) "@${data.author}" else "Instagram Media"
        tvResultTitle.text = data.title
        val count = data.mediaItems.size
        tvOptionsLabel.text = if (count > 1) "Download Options ($count files)" else "Download Ready"
        renderMediaOptions()
        resultCard.visibility = View.VISIBLE
    }

    private fun renderMediaOptions() {
        val data = currentResult ?: return
        mediaItemsContainer.removeAllViews()
        val inflater = LayoutInflater.from(this)

        data.mediaItems.forEachIndexed { idx, item ->
            val row = inflater.inflate(R.layout.item_media_option, mediaItemsContainer, false)
            val cb = row.findViewById<CheckBox>(R.id.cbSelect)
            val img = row.findViewById<ImageView>(R.id.imgThumb)
            val label = row.findViewById<TextView>(R.id.tvItemLabel)
            val meta = row.findViewById<TextView>(R.id.tvItemMeta)
            val saveBtn = row.findViewById<TextView>(R.id.btnSingleSave)

            cb.isChecked = idx in selectedIndices
            cb.setOnCheckedChangeListener { _, isChecked ->
                if (isChecked) selectedIndices.add(idx) else selectedIndices.remove(idx)
                updateDownloadSelectedLabel()
            }

            label.text = item.label
            val dims = if (item.width != null && item.height != null && item.width > 0) {
                "${item.width}×${item.height}"
            } else {
                if (item.isVideo) "MP4 Video" else "JPG Image"
            }
            meta.text = dims

            val thumbUrl = item.thumbnail ?: if (!item.isVideo) item.url else data.thumbnail
            if (!thumbUrl.isNullOrEmpty()) {
                loadImageAsync(thumbUrl, img)
                img.setOnClickListener { showPreviewDialog(item.label, thumbUrl) }
            }

            saveBtn.setOnClickListener {
                enqueueDownload(data, item, idx)
                Toast.makeText(this, "Saving ${item.label}...", Toast.LENGTH_SHORT).show()
            }

            row.setOnClickListener { cb.isChecked = !cb.isChecked }
            mediaItemsContainer.addView(row)
        }

        updateDownloadSelectedLabel()
    }

    private fun updateDownloadSelectedLabel() {
        val total = currentResult?.mediaItems?.size ?: 0
        val sel = selectedIndices.size
        btnSelectAll.text = if (sel == total && total > 0) "Clear selection" else "Select all"
        btnDownloadSelected.text = when {
            sel == 0 -> "Select items to download"
            sel == 1 -> "Download 1 File"
            else -> "Download $sel Files"
        }
        btnDownloadSelected.alpha = if (sel == 0) 0.5f else 1f
    }

    private fun enqueueDownload(data: ResolveSuccess, item: MediaItem, index: Int) {
        try {
            val ext = if (item.isVideo) "mp4" else "jpg"
            val suffix = if (data.mediaItems.size > 1) "-${index + 1}" else ""
            val filename = InstagramExtractor.sanitizeFilename("guru-insta-${data.shortcode}$suffix.$ext")

            val req = DownloadManager.Request(Uri.parse(item.url)).apply {
                setTitle(filename)
                setDescription("Saving from Guru Insta Saver")
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(
                    Environment.DIRECTORY_DOWNLOADS,
                    "GuruInstaSaver/$filename"
                )
                addRequestHeader("User-Agent", "Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0.0.0 Mobile Safari/537.36")
                setAllowedOverMetered(true)
                setAllowedOverRoaming(true)
            }
            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            dm.enqueue(req)
        } catch (e: Throwable) {
            Toast.makeText(this, "Download failed: ${e.message}", Toast.LENGTH_SHORT).show()
        }
    }

    private fun loadImageAsync(urlStr: String, target: ImageView) {
        val cached = imageCache.get(urlStr)
        if (cached != null) {
            target.setImageBitmap(cached)
            return
        }
        target.tag = urlStr
        executor.execute {
            val bmp = try {
                val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 6000
                    readTimeout = 6000
                    setRequestProperty("User-Agent", "Mozilla/5.0")
                }
                conn.inputStream.use { BitmapFactory.decodeStream(it) }.also { conn.disconnect() }
            } catch (_: Throwable) {
                null
            }
            if (bmp != null) {
                imageCache.put(urlStr, bmp)
                runOnUiThread {
                    if (target.tag == urlStr) target.setImageBitmap(bmp)
                }
            }
        }
    }

    private fun showPreviewDialog(title: String, imageUrl: String) {
        val iv = ImageView(this).apply {
            adjustViewBounds = true
            setPadding(24, 24, 24, 24)
        }
        loadImageAsync(imageUrl, iv)
        AlertDialog.Builder(this)
            .setTitle(title)
            .setView(iv)
            .setPositiveButton("Close", null)
            .show()
    }

    private fun addHistory(data: ResolveSuccess) {
        val entry = HistoryEntry(
            shortcode = data.shortcode,
            sourceUrl = data.sourceUrl,
            title = data.title,
            author = data.author,
            isVideo = data.isVideo,
            itemCount = data.mediaItems.size,
            savedAtMs = System.currentTimeMillis()
        )
        history.removeAll { it.shortcode == data.shortcode }
        history.add(0, entry)
        while (history.size > 12) history.removeAt(history.size - 1)
        saveHistory()
        renderHistory()
    }

    private fun renderHistory() {
        historyContainer.removeAllViews()
        if (history.isEmpty()) {
            historyHeader.visibility = View.GONE
            return
        }
        historyHeader.visibility = View.VISIBLE
        val inflater = LayoutInflater.from(this)
        for (entry in history) {
            val row = inflater.inflate(R.layout.item_history, historyContainer, false)
            val icon = row.findViewById<TextView>(R.id.tvHistoryIcon)
            val title = row.findViewById<TextView>(R.id.tvHistoryTitle)
            val meta = row.findViewById<TextView>(R.id.tvHistoryMeta)
            val del = row.findViewById<TextView>(R.id.btnDeleteHistory)

            icon.text = when {
                entry.itemCount > 1 -> "⧉"
                entry.isVideo -> "▶"
                else -> "▣"
            }
            title.text = entry.title
            val filesLabel = if (entry.itemCount == 1) "1 file" else "${entry.itemCount} files"
            meta.text = "${entry.shortcode} · $filesLabel · ${formatRelativeTime(entry.savedAtMs)}"

            row.setOnClickListener {
                etUrl.setText(entry.sourceUrl)
                etUrl.setSelection(entry.sourceUrl.length)
                resolveUrl(entry.sourceUrl)
            }
            del.setOnClickListener {
                history.removeAll { it.shortcode == entry.shortcode }
                saveHistory()
                renderHistory()
            }
            historyContainer.addView(row)
        }
    }

    private fun formatRelativeTime(ms: Long): String {
        val diffSec = maxOf(0L, (System.currentTimeMillis() - ms) / 1000L)
        if (diffSec < 60) return "Just now"
        val mins = diffSec / 60
        if (mins < 60) return "${mins}m ago"
        val hrs = mins / 60
        if (hrs < 24) return "${hrs}h ago"
        return "${hrs / 24}d ago"
    }

    private fun saveHistory() {
        val arr = JSONArray()
        for (h in history) {
            arr.put(
                JSONObject()
                    .put("shortcode", h.shortcode)
                    .put("sourceUrl", h.sourceUrl)
                    .put("title", h.title)
                    .put("author", h.author ?: "")
                    .put("isVideo", h.isVideo)
                    .put("itemCount", h.itemCount)
                    .put("savedAtMs", h.savedAtMs)
            )
        }
        getSharedPreferences(HISTORY_PREFS, Context.MODE_PRIVATE)
            .edit().putString(HISTORY_KEY, arr.toString()).apply()
    }

    private fun loadHistory() {
        val raw = getSharedPreferences(HISTORY_PREFS, Context.MODE_PRIVATE)
            .getString(HISTORY_KEY, null) ?: return
        try {
            val arr = JSONArray(raw)
            history.clear()
            for (i in 0 until arr.length()) {
                val o = arr.optJSONObject(i) ?: continue
                history.add(
                    HistoryEntry(
                        shortcode = o.optString("shortcode"),
                        sourceUrl = o.optString("sourceUrl"),
                        title = o.optString("title"),
                        author = o.optString("author").takeIf { it.isNotEmpty() },
                        isVideo = o.optBoolean("isVideo", false),
                        itemCount = o.optInt("itemCount", 1),
                        savedAtMs = o.optLong("savedAtMs", System.currentTimeMillis())
                    )
                )
            }
        } catch (_: Throwable) {
            // ignore corrupted prefs
        }
    }

    private fun hideKeyboard() {
        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        imm.hideSoftInputFromWindow(etUrl.windowToken, 0)
    }

    override fun onDestroy() {
        executor.shutdownNow()
        super.onDestroy()
    }

    companion object {
        private const val HISTORY_PREFS = "guru_insta_saver_history_prefs"
        private const val HISTORY_KEY = "recent_saves_v1"
    }
}
