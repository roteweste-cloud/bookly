package de.lireo.bookly

import android.webkit.JavascriptInterface

class WebAppBridge(
    private val onSetSystemBars: (colorHex: String, isDark: Boolean) -> Unit,
    private val onSetImmersive: (enabled: Boolean) -> Unit,
    private val onCheckUpdates: () -> Unit,
    private val onOpenPdf: (url: String, title: String) -> Unit,
    private val onSetVolumeKeyPaging: (enabled: Boolean) -> Unit,
    private val onSetKeepScreenOn: (enabled: Boolean) -> Unit,
    private val onHapticTick: (strength: Int) -> Unit,
    private val onSetAutoBrightness: (enabled: Boolean) -> Unit,
    private val onSetAudioPlaybackState: (jsonState: String) -> Unit,
    private val lightSensorAvailable: () -> Boolean,
    private val systemDark: () -> Boolean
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

    @JavascriptInterface
    fun setVolumeKeyPaging(enabled: Boolean) {
        onSetVolumeKeyPaging(enabled)
    }

    @JavascriptInterface
    fun setKeepScreenOn(enabled: Boolean) {
        onSetKeepScreenOn(enabled)
    }

    @JavascriptInterface
    fun setAutoBrightness(enabled: Boolean) {
        onSetAutoBrightness(enabled)
    }

    @JavascriptInterface
    fun hasLightSensor(): Boolean = lightSensorAvailable()

    @JavascriptInterface
    fun isSystemDark(): Boolean = systemDark()

    @JavascriptInterface
    fun hapticTick(strength: Int) {
        onHapticTick(strength)
    }

    @JavascriptInterface
    fun setAudioPlaybackState(jsonState: String) {
        onSetAudioPlaybackState(jsonState)
    }
}
