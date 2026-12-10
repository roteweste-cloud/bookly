package de.lireo.bookly

import android.webkit.JavascriptInterface

class WebAppBridge(
    private val onSetSystemBars: (colorHex: String, isDark: Boolean) -> Unit,
    private val onSetImmersive: (enabled: Boolean) -> Unit,
    private val onCheckUpdates: () -> Unit,
    private val onOpenPdf: (url: String, title: String) -> Unit
) {
    @JavascriptInterface
    fun getAppVersion(): String = BuildConfig.VERSION_NAME

    @JavascriptInterface
    fun getVersionCode(): Int = BuildConfig.VERSION_CODE

    @JavascriptInterface
    fun setSystemBars(colorHex: String, isDark: Boolean) {
        onSetSystemBars(colorHex, isDark)
    }

    @JavascriptInterface
    fun setImmersive(enabled: Boolean) {
        onSetImmersive(enabled)
    }

    @JavascriptInterface
    fun checkForUpdates() {
        onCheckUpdates()
    }

    @JavascriptInterface
    fun openPdf(url: String, title: String) {
        onOpenPdf(url, title)
    }
}
