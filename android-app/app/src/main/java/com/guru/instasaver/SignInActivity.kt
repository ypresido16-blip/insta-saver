package com.guru.instasaver

import android.annotation.SuppressLint
import android.os.Bundle
import android.view.View
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * Optional on-device Instagram sign-in used ONLY for Stories/Highlights.
 * Reels, Videos, Photos, Carousels, and Share links work completely anonymously.
 */
class SignInActivity : AppCompatActivity() {

    private lateinit var webView: WebView
    private lateinit var sessionStore: SessionStore

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_sign_in)

        val rootSignIn = findViewById<View>(R.id.rootSignIn)
        ViewCompat.setOnApplyWindowInsetsListener(rootSignIn) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        sessionStore = SessionStore(this)
        webView = findViewById(R.id.webViewLogin)

        val btnBack = findViewById<TextView>(R.id.btnBack)
        val btnDone = findViewById<TextView>(R.id.btnDone)

        btnBack.setOnClickListener { finish() }
        btnDone.setOnClickListener { captureAndFinish() }

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            loadWithOverviewMode = true
            useWideViewPort = true
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val url = request?.url?.toString().orEmpty()
                return !(url.contains("instagram.com") || url.contains("facebook.com"))
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                val cookies = CookieManager.getInstance().getCookie("https://www.instagram.com")
                if (!cookies.isNullOrEmpty() && cookies.contains("sessionid=")) {
                    sessionStore.saveCookie(cookies)
                }
            }
        }

        webView.loadUrl("https://www.instagram.com/accounts/login/")
    }

    private fun captureAndFinish() {
        val cm = CookieManager.getInstance()
        cm.flush()
        val cookies = cm.getCookie("https://www.instagram.com").orEmpty()
        if (cookies.contains("sessionid=")) {
            sessionStore.saveCookie(cookies)
            Toast.makeText(this, "Stories session saved on this phone!", Toast.LENGTH_SHORT).show()
            setResult(RESULT_OK)
        } else {
            Toast.makeText(this, "No Instagram login detected yet.", Toast.LENGTH_SHORT).show()
        }
        finish()
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }
}
