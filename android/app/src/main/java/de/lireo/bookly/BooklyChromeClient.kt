package de.lireo.bookly

import android.content.Intent
import android.net.Uri
import android.view.View
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView

class BooklyChromeClient(
    private val onProgressChangedCallback: (Int) -> Unit,
    private val onFileChooserRequested: (ValueCallback<Array<Uri>>, Intent) -> Unit,
    private val onEnterFullscreen: (View, CustomViewCallback) -> Unit,
    private val onExitFullscreen: () -> Unit
) : WebChromeClient() {

    override fun onProgressChanged(view: WebView, newProgress: Int) {
        super.onProgressChanged(view, newProgress)
        onProgressChangedCallback(newProgress)
    }

    override fun onShowFileChooser(
        webView: WebView,
        filePathCallback: ValueCallback<Array<Uri>>,
        fileChooserParams: FileChooserParams
    ): Boolean {
        val intent = try {
            fileChooserParams.createIntent()
        } catch (_: Exception) {
            Intent(Intent.ACTION_GET_CONTENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
            }
        }
        onFileChooserRequested(filePathCallback, intent)
        return true
    }

    override fun onShowCustomView(view: View, callback: CustomViewCallback) {
        onEnterFullscreen(view, callback)
    }

    override fun onHideCustomView() {
        onExitFullscreen()
    }
}
