package de.lireo.bookly

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import androidx.core.content.ContextCompat
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.View
import android.view.WindowManager
import android.webkit.CookieManager
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import com.google.android.material.button.MaterialButton
import kotlinx.coroutines.launch

class MainActivity : AppCompatActivity() {

    private lateinit var rootContainer: FrameLayout
    private lateinit var webView: WebView
    private lateinit var progressBar: ProgressBar
    private lateinit var fullscreenContainer: FrameLayout
    private lateinit var offlineContainer: LinearLayout
    private lateinit var updateManager: UpdateManager
    private lateinit var autoBrightness: AmbientBrightnessController
    private var systemNight = false

    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var customView: View? = null
    private var customViewCallback: WebChromeClient.CustomViewCallback? = null
    private var isImmersive = false
    private var lastSafeTopDp = -1
    private var lastSafeBottomDp = -1
    private var volumeKeyPagingEnabled = false
    private var audiobookActive = false
    private var notificationPermRequested = false
    private var lastBackPressMs = 0L

    private val notificationPermLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { /* optional */ }

    private val fileChooserLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val uris = WebChromeClient.FileChooserParams.parseResult(result.resultCode, result.data)
            fileChooserCallback?.onReceiveValue(uris)
            fileChooserCallback = null
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        rootContainer = findViewById(R.id.root_container)
        webView = findViewById(R.id.webview)
        progressBar = findViewById(R.id.page_progress)
        fullscreenContainer = findViewById(R.id.fullscreen_container)
        offlineContainer = findViewById(R.id.offline_container)

        findViewById<MaterialButton>(R.id.btn_retry).setOnClickListener {
            offlineContainer.visibility = View.GONE
            autoBrightness.setEnabled(false)
            webView.reload()
        }

        setupEdgeToEdgeInsets()
        systemNight = isNight(resources.configuration)
        val startColor = if (systemNight) "#171614" else "#F5F1E8"
        applySystemBars(startColor, isDark = systemNight)
        webView.setBackgroundColor(Color.parseColor(startColor))

        updateManager = UpdateManager(this, lifecycleScope)
        autoBrightness = AmbientBrightnessController(this)

        AudiobookForegroundService.commandListener = { action, arg ->
            runOnUiThread {
                val safeAct = action.replace("'", "")
                val safeArg = arg.replace("'", "")
                webView.evaluateJavascript(
                    "(function(){ if (typeof window.__booklyAudioCommand === 'function') window.__booklyAudioCommand('$safeAct', '$safeArg'); })()",
                    null
                )
            }
        }

        configureWebView()
        setupBackHandling()

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState)
        } else {
            webView.loadUrl(resolveStartUrl(intent))
        }

        updateManager.checkForUpdates(manual = false)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        val url = resolveStartUrl(intent)
        if (url != BuildConfig.BOOKLY_BASE_URL) {
            webView.loadUrl(url)
        }
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
        autoBrightness.onResume()
        updateManager.onResumeAfterPermissionCheck()
    }

    // uiMode steht in configChanges: Hell/Dunkel-Wechsel ohne Neustart an die Seite melden.
    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val night = isNight(newConfig)
        if (night == systemNight) return
        systemNight = night
        webView.setBackgroundColor(Color.parseColor(if (night) "#171614" else "#F5F1E8"))
        webView.evaluateJavascript(
            "(function(){ if (typeof window.__booklySystemThemeChanged === 'function') window.__booklySystemThemeChanged(); })()",
            null
        )
    }

    private fun isNight(config: Configuration): Boolean =
        (config.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES

    override fun onPause() {
        webView.evaluateJavascript(
            "(function(){ if (typeof window.__booklyFlushProgress === 'function') window.__booklyFlushProgress(true); })()",
            null
        )
        CookieManager.getInstance().flush()
        autoBrightness.onPause()
        // WebView nur pausieren, wenn kein Hörbuch aktiv läuft – sonst bricht die Hintergrundwiedergabe ab
        if (!audiobookActive && !AudiobookForegroundService.isAudioPlaying) {
            webView.onPause()
        }
        super.onPause()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        webView.saveState(outState)
    }

    override fun onDestroy() {
        AudiobookForegroundService.commandListener = null
        stopService(Intent(this, AudiobookForegroundService::class.java))
        CookieManager.getInstance().flush()
        webView.destroy()
        super.onDestroy()
    }

    private fun resolveStartUrl(intent: Intent?): String {
        val data = intent?.data
        if (data != null && data.host.equals("lireo.de", ignoreCase = true) &&
            (data.path?.startsWith("/bookly") == true)
        ) {
            return data.toString()
        }
        return BuildConfig.BOOKLY_BASE_URL
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(webView, true)

        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            allowFileAccess = false
            allowContentAccess = true
            useWideViewPort = true
            loadWithOverviewMode = true
            builtInZoomControls = false
            displayZoomControls = false
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = false
            userAgentString = "$userAgentString BooklyAndroid/${BuildConfig.VERSION_NAME}"
        }

        webView.addJavascriptInterface(
            WebAppBridge(
                onSetSystemBars = { colorHex, isDark ->
                    runOnUiThread { applySystemBars(colorHex, isDark) }
                },
                onSetImmersive = { enabled ->
                    runOnUiThread { applyImmersiveMode(enabled) }
                },
                onCheckUpdates = {
                    runOnUiThread { updateManager.checkForUpdates(manual = true) }
                },
                onOpenPdf = { url, title ->
                    runOnUiThread { openPdfNatively(url, title) }
                },
                onSetVolumeKeyPaging = { enabled ->
                    volumeKeyPagingEnabled = enabled
                },
                onSetKeepScreenOn = { enabled ->
                    runOnUiThread {
                        if (enabled) {
                            window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                        } else {
                            window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                        }
                    }
                },
                onHapticTick = { strength ->
                    runOnUiThread {
                        val code = if (strength > 0) {
                            HapticFeedbackConstants.CONTEXT_CLICK
                        } else {
                            HapticFeedbackConstants.CLOCK_TICK
                        }
                        webView.performHapticFeedback(code)
                    }
                },
                onSetAutoBrightness = { enabled ->
                    runOnUiThread { autoBrightness.setEnabled(enabled) }
                },
                onSetAudioPlaybackState = { jsonState ->
                    runOnUiThread { handleAudioPlaybackState(jsonState) }
                },
                lightSensorAvailable = { autoBrightness.hasSensor },
                systemDark = { isNight(resources.configuration) }
            ),
            "BooklyAndroid"
        )

        webView.webViewClient = BooklyWebViewClient(
            context = this,
            onPageLoaded = {
                offlineContainer.visibility = View.GONE
            },
            onMainFrameError = {
                offlineContainer.visibility = View.VISIBLE
            }
        )

        webView.webChromeClient = BooklyChromeClient(
            onProgressChangedCallback = { progress ->
                if (progress in 1..99) {
                    progressBar.visibility = View.VISIBLE
                    progressBar.progress = progress
                } else {
                    progressBar.visibility = View.GONE
                }
            },
            onFileChooserRequested = { callback, intent ->
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = callback
                try {
                    fileChooserLauncher.launch(intent)
                } catch (_: Exception) {
                    fileChooserCallback = null
                    callback.onReceiveValue(null)
                }
            },
            onEnterFullscreen = { view, callback ->
                customView = view
                customViewCallback = callback
                fullscreenContainer.removeAllViews()
                fullscreenContainer.addView(view)
                fullscreenContainer.visibility = View.VISIBLE
                applyImmersiveMode(true)
            },
            onExitFullscreen = {
                fullscreenContainer.removeAllViews()
                fullscreenContainer.visibility = View.GONE
                customViewCallback?.onCustomViewHidden()
                customView = null
                customViewCallback = null
                applyImmersiveMode(false)
            }
        )

        webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            DownloadHelper.enqueueAuthenticatedDownload(
                context = this,
                url = url,
                userAgent = userAgent,
                contentDisposition = contentDisposition,
                mimeType = mimeType
            )
        }
    }

    private fun handleAudioPlaybackState(jsonState: String) {
        val obj = runCatching { org.json.JSONObject(jsonState) }.getOrNull() ?: return
        val active = obj.optBoolean("active", false)
        val playing = obj.optBoolean("playing", false)
        audiobookActive = active && playing

        if (!active) {
            stopService(Intent(this, AudiobookForegroundService::class.java))
            return
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && !notificationPermRequested) {
            val granted = ContextCompat.checkSelfPermission(
                this, Manifest.permission.POST_NOTIFICATIONS
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notificationPermRequested = true
                notificationPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }

        val svcIntent = Intent(this, AudiobookForegroundService::class.java).apply {
            action = AudiobookForegroundService.ACTION_UPDATE
            putExtra(AudiobookForegroundService.EXTRA_STATE_JSON, jsonState)
        }
        ContextCompat.startForegroundService(this, svcIntent)
    }

    private fun openPdfNatively(url: String, title: String) {
        Toast.makeText(this, R.string.pdf_loading, Toast.LENGTH_SHORT).show()
        lifecycleScope.launch {
            try {
                DownloadHelper.downloadAndOpenPdf(this@MainActivity, url, title)
            } catch (_: Exception) {
                Toast.makeText(this@MainActivity, R.string.pdf_open_error, Toast.LENGTH_LONG).show()
            }
        }
    }

    private fun setupEdgeToEdgeInsets() {
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { view, insets ->
            val cutout = insets.getInsets(WindowInsetsCompat.Type.displayCutout())
            if (isImmersive) {
                view.setPadding(0, 0, 0, 0)
                val density = resources.displayMetrics.density.coerceAtLeast(1f)
                val topDp = (cutout.top / density).toInt()
                val bottomDp = (cutout.bottom / density).toInt()
                syncWebSafeAreaInsets(topDp, bottomDp)
            } else {
                val bars = insets.getInsets(
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime()
                )
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
                syncWebSafeAreaInsets(0, 0)
            }
            insets
        }
    }

    private fun syncWebSafeAreaInsets(topDp: Int, bottomDp: Int) {
        if (topDp == lastSafeTopDp && bottomDp == lastSafeBottomDp) return
        lastSafeTopDp = topDp
        lastSafeBottomDp = bottomDp
        webView.evaluateJavascript(
            "(function(){ var s = document.documentElement.style; s.setProperty('--bookly-safe-top','${topDp}px'); s.setProperty('--bookly-safe-bottom','${bottomDp}px'); })()",
            null
        )
    }

    private fun applySystemBars(colorHex: String, isDark: Boolean) {
        val color = runCatching { Color.parseColor(colorHex) }.getOrDefault(Color.parseColor("#F5F1E8"))
        rootContainer.setBackgroundColor(color)
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.isAppearanceLightStatusBars = !isDark
        controller.isAppearanceLightNavigationBars = !isDark
    }

    private fun applyImmersiveMode(enabled: Boolean) {
        isImmersive = enabled
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        if (enabled) {
            controller.systemBarsBehavior =
                WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            controller.show(WindowInsetsCompat.Type.systemBars())
        }
        ViewCompat.requestApplyInsets(rootContainer)
    }

    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        if (volumeKeyPagingEnabled) {
            val code = event.keyCode
            if (code == KeyEvent.KEYCODE_VOLUME_DOWN || code == KeyEvent.KEYCODE_VOLUME_UP) {
                if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) {
                    val dir = if (code == KeyEvent.KEYCODE_VOLUME_DOWN) "next" else "prev"
                    webView.evaluateJavascript(
                        "(function(){ if (typeof window.__booklyVolumeKey === 'function') window.__booklyVolumeKey('$dir'); })()",
                        null
                    )
                }
                return true
            }
        }
        return super.dispatchKeyEvent(event)
    }

    private fun setupBackHandling() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (customView != null) {
                    customViewCallback?.onCustomViewHidden()
                    return
                }
                webView.evaluateJavascript(
                    "(function(){ return typeof window.__booklyHandleBack === 'function' && window.__booklyHandleBack(); })()"
                ) { result ->
                    if (result == "true") return@evaluateJavascript
                    if (webView.canGoBack()) {
                        webView.goBack()
                    } else {
                        val now = System.currentTimeMillis()
                        if (now - lastBackPressMs < 2000L) {
                            finish()
                        } else {
                            lastBackPressMs = now
                            Toast.makeText(
                                this@MainActivity,
                                R.string.press_back_again,
                                Toast.LENGTH_SHORT
                            ).show()
                        }
                    }
                }
            }
        })
    }
}
