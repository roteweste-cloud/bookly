package de.lireo.bookly

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import android.webkit.CookieManager
import androidx.core.app.NotificationCompat
import androidx.media.app.NotificationCompat.MediaStyle
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL

class AudiobookForegroundService : Service() {

    companion object {
        const val CHANNEL_ID = "bookly_audiobook_playback"
        const val NOTIFICATION_ID = 4201

        const val ACTION_UPDATE = "de.lireo.bookly.audio.UPDATE"
        const val ACTION_STOP = "de.lireo.bookly.audio.STOP"
        const val ACTION_CMD_TOGGLE = "de.lireo.bookly.audio.TOGGLE"
        const val ACTION_CMD_PREV = "de.lireo.bookly.audio.PREV"
        const val ACTION_CMD_NEXT = "de.lireo.bookly.audio.NEXT"
        const val ACTION_CMD_BACK15 = "de.lireo.bookly.audio.BACK15"
        const val ACTION_CMD_FWD15 = "de.lireo.bookly.audio.FWD15"
        const val EXTRA_STATE_JSON = "state_json"

        @Volatile
        var isAudioPlaying: Boolean = false

        @Volatile
        var commandListener: ((action: String, arg: String) -> Unit)? = null
    }

    private lateinit var mediaSession: MediaSessionCompat
    private lateinit var audioManager: AudioManager
    private var focusRequest: AudioFocusRequest? = null
    private var wakeLock: PowerManager.WakeLock? = null
    private val serviceScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private var lastCoverUrl: String = ""
    private var lastCoverBitmap: Bitmap? = null
    private var currentTitle: String = "Bookly Hörbuch"
    private var currentChapter: String = ""
    private var currentAuthor: String = ""
    private var currentPlaying: Boolean = false
    private var currentDurationMs: Long = 0L
    private var currentPositionMs: Long = 0L
    private var currentSpeed: Float = 1.0f

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY && currentPlaying) {
                commandListener?.invoke("pause", "")
            }
        }
    }
    private var noisyRegistered = false

    private val focusChangeListener = AudioManager.OnAudioFocusChangeListener { focusChange ->
        when (focusChange) {
            AudioManager.AUDIOFOCUS_LOSS,
            AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> {
                if (currentPlaying) {
                    commandListener?.invoke("pause", "")
                }
            }
        }
    }

    override fun onCreate() {
        super.onCreate()
        createNotificationChannel()
        audioManager = getSystemService(Context.AUDIO_SERVICE) as AudioManager

        mediaSession = MediaSessionCompat(this, "BooklyAudiobookSession").apply {
            setCallback(object : MediaSessionCompat.Callback() {
                override fun onPlay() { commandListener?.invoke("play", "") }
                override fun onPause() { commandListener?.invoke("pause", "") }
                override fun onSkipToPrevious() { commandListener?.invoke("prev", "") }
                override fun onSkipToNext() { commandListener?.invoke("next", "") }
                override fun onRewind() { commandListener?.invoke("seek_rel", "-15") }
                override fun onFastForward() { commandListener?.invoke("seek_rel", "15") }
                override fun onSeekTo(pos: Long) { commandListener?.invoke("seek_to", (pos / 1000.0).toString()) }
                override fun onStop() {
                    commandListener?.invoke("stop", "")
                    stopSelfSafely()
                }
            })
            isActive = true
        }

        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            registerReceiver(noisyReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("DEPRECATION")
            registerReceiver(noisyReceiver, filter)
        }
        noisyRegistered = true
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                stopSelfSafely()
                return START_NOT_STICKY
            }
            ACTION_CMD_TOGGLE -> commandListener?.invoke("toggle", "")
            ACTION_CMD_PREV -> commandListener?.invoke("prev", "")
            ACTION_CMD_NEXT -> commandListener?.invoke("next", "")
            ACTION_CMD_BACK15 -> commandListener?.invoke("seek_rel", "-15")
            ACTION_CMD_FWD15 -> commandListener?.invoke("seek_rel", "15")
            ACTION_UPDATE -> {
                val raw = intent.getStringExtra(EXTRA_STATE_JSON) ?: return START_NOT_STICKY
                handleStateUpdate(raw)
            }
        }
        return START_NOT_STICKY
    }

    private fun handleStateUpdate(rawJson: String) {
        val obj = runCatching { JSONObject(rawJson) }.getOrNull() ?: return
        val active = obj.optBoolean("active", false)
        if (!active) {
            stopSelfSafely()
            return
        }

        currentPlaying = obj.optBoolean("playing", false)
        isAudioPlaying = currentPlaying
        currentTitle = obj.optString("title", "Bookly Hörbuch").ifBlank { "Bookly Hörbuch" }
        currentChapter = obj.optString("chapter", "")
        currentAuthor = obj.optString("author", "")
        currentDurationMs = (obj.optDouble("durationSec", 0.0) * 1000.0).toLong().coerceAtLeast(0L)
        currentPositionMs = (obj.optDouble("positionSec", 0.0) * 1000.0).toLong().coerceAtLeast(0L)
        currentSpeed = obj.optDouble("speed", 1.0).toFloat().coerceIn(0.5f, 3.0f)

        val coverUrl = obj.optString("coverUrl", "")
        if (coverUrl.isNotBlank() && coverUrl != lastCoverUrl) {
            lastCoverUrl = coverUrl
            loadCoverAsync(coverUrl)
        }

        if (currentPlaying) {
            requestAudioFocus()
            acquireWakeLock()
        } else {
            releaseWakeLock()
        }

        updateMediaSessionState()
        val notification = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
    }

    private fun loadCoverAsync(urlStr: String) {
        serviceScope.launch {
            val bmp = runCatching {
                val conn = (URL(urlStr).openConnection() as HttpURLConnection).apply {
                    connectTimeout = 5000
                    readTimeout = 5000
                    val cookie = CookieManager.getInstance().getCookie(urlStr)
                    if (!cookie.isNullOrBlank()) setRequestProperty("Cookie", cookie)
                }
                conn.inputStream.use { BitmapFactory.decodeStream(it) }
            }.getOrNull()
            if (bmp != null) {
                lastCoverBitmap = bmp
                updateMediaSessionState()
                val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                nm.notify(NOTIFICATION_ID, buildNotification())
            }
        }
    }

    private fun updateMediaSessionState() {
        val metaBuilder = MediaMetadataCompat.Builder()
            .putString(MediaMetadataCompat.METADATA_KEY_TITLE, currentChapter.ifBlank { currentTitle })
            .putString(MediaMetadataCompat.METADATA_KEY_ALBUM, currentTitle)
            .putString(MediaMetadataCompat.METADATA_KEY_ARTIST, currentAuthor.ifBlank { "Bookly" })
            .putLong(MediaMetadataCompat.METADATA_KEY_DURATION, currentDurationMs)
        lastCoverBitmap?.let { metaBuilder.putBitmap(MediaMetadataCompat.METADATA_KEY_ALBUM_ART, it) }
        mediaSession.setMetadata(metaBuilder.build())

        val actions = PlaybackStateCompat.ACTION_PLAY or
            PlaybackStateCompat.ACTION_PAUSE or
            PlaybackStateCompat.ACTION_PLAY_PAUSE or
            PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS or
            PlaybackStateCompat.ACTION_SKIP_TO_NEXT or
            PlaybackStateCompat.ACTION_REWIND or
            PlaybackStateCompat.ACTION_FAST_FORWARD or
            PlaybackStateCompat.ACTION_SEEK_TO or
            PlaybackStateCompat.ACTION_STOP

        val stateCode = if (currentPlaying) PlaybackStateCompat.STATE_PLAYING else PlaybackStateCompat.STATE_PAUSED
        val pbState = PlaybackStateCompat.Builder()
            .setActions(actions)
            .setState(stateCode, currentPositionMs, if (currentPlaying) currentSpeed else 0f)
            .build()
        mediaSession.setPlaybackState(pbState)
    }

    private fun buildNotification(): Notification {
        val openIntent = Intent(this, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
        }
        val contentPending = PendingIntent.getActivity(
            this, 0, openIntent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        )

        fun serviceAction(action: String, reqCode: Int): PendingIntent {
            val i = Intent(this, AudiobookForegroundService::class.java).apply { this.action = action }
            return PendingIntent.getService(
                this, reqCode, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }

        val playPauseIcon = if (currentPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        val playPauseLabel = if (currentPlaying) "Pause" else "Abspielen"

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(currentTitle)
            .setContentText(currentChapter.ifBlank { currentAuthor })
            .setSubText(currentAuthor.ifBlank { null })
            .setContentIntent(contentPending)
            .setOngoing(currentPlaying)
            .setShowWhen(false)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .addAction(android.R.drawable.ic_media_rew, "-15s", serviceAction(ACTION_CMD_BACK15, 1))
            .addAction(playPauseIcon, playPauseLabel, serviceAction(ACTION_CMD_TOGGLE, 2))
            .addAction(android.R.drawable.ic_media_ff, "+15s", serviceAction(ACTION_CMD_FWD15, 3))
            .addAction(android.R.drawable.ic_media_next, "Weiter", serviceAction(ACTION_CMD_NEXT, 4))
            .setStyle(
                MediaStyle()
                    .setMediaSession(mediaSession.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )
        lastCoverBitmap?.let { builder.setLargeIcon(it) }
        return builder.build()
    }

    private fun requestAudioFocus() {
        if (focusRequest != null) return
        val attrs = AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_MEDIA)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN)
            .setAudioAttributes(attrs)
            .setOnAudioFocusChangeListener(focusChangeListener)
            .build()
        focusRequest = req
        audioManager.requestAudioFocus(req)
    }

    private fun abandonAudioFocus() {
        focusRequest?.let { audioManager.abandonAudioFocusRequest(it) }
        focusRequest = null
    }

    private fun acquireWakeLock() {
        if (wakeLock?.isHeld == true) return
        val pm = getSystemService(Context.POWER_SERVICE) as PowerManager
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Bookly:AudiobookPlayback").apply {
            setReferenceCounted(false)
            acquire(60 * 60 * 1000L) // Sicherheits-Timeout 60 Min., wird bei Updates erneuert
        }
    }

    private fun releaseWakeLock() {
        runCatching {
            if (wakeLock?.isHeld == true) wakeLock?.release()
        }
        wakeLock = null
    }

    private fun stopSelfSafely() {
        isAudioPlaying = false
        currentPlaying = false
        releaseWakeLock()
        abandonAudioFocus()
        stopForeground(STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun createNotificationChannel() {
        val nm = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val ch = NotificationChannel(
            CHANNEL_ID,
            "Bookly Hörbuch-Wiedergabe",
            NotificationManager.IMPORTANCE_LOW
        ).apply {
            description = "Steuerung für laufende Hörbücher auf dem Sperrbildschirm"
            setShowBadge(false)
        }
        nm.createNotificationChannel(ch)
    }

    override fun onDestroy() {
        isAudioPlaying = false
        releaseWakeLock()
        abandonAudioFocus()
        if (noisyRegistered) {
            runCatching { unregisterReceiver(noisyReceiver) }
            noisyRegistered = false
        }
        mediaSession.isActive = false
        mediaSession.release()
        serviceScope.cancel()
        super.onDestroy()
    }

    override fun onBind(intent: Intent?): IBinder? = null
}
