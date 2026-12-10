package de.lireo.bookly

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient

class BooklyWebViewClient(
    private val context: Context,
    private val onPageLoaded: () -> Unit,
    private val onMainFrameError: () -> Unit
) : WebViewClient() {

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val uri = request.url ?: return false
        val url = uri.toString()

        // Bookly-Downloads & Exporte mit Session-Cookie an DownloadManager übergeben
        if (isBooklyHost(uri) && isDownloadUrl(url)) {
            DownloadHelper.enqueueAuthenticatedDownload(
                context = context,
                url = url,
                userAgent = view.settings.userAgentString,
                contentDisposition = null,
                mimeType = null
            )
            return true
        }

        // Normale Bookly-Navigation innerhalb der WebView belassen
        if (isBooklyHost(uri)) {
            return false
        }

        // Externe Links im System-Browser öffnen
        val intent = Intent(Intent.ACTION_VIEW, uri).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        runCatching { context.startActivity(intent) }
        return true
    }

    override fun onPageFinished(view: WebView, url: String) {
        super.onPageFinished(view, url)
        onPageLoaded()
    }

    override fun onReceivedError(
        view: WebView,
        request: WebResourceRequest,
        error: WebResourceError
    ) {
        super.onReceivedError(view, request, error)
        if (request.isForMainFrame) {
            onMainFrameError()
        }
    }

    private fun isBooklyHost(uri: Uri): Boolean {
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase() ?: return false
        val path = uri.path ?: ""
        return (scheme == "https" || scheme == "http") &&
            host == "lireo.de" &&
            path.startsWith("/bookly")
    }

    private fun isDownloadUrl(url: String): Boolean {
        return url.contains("download=1") || url.contains("/highlights/export")
    }
}
