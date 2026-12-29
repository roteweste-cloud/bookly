package de.lireo.bookly

import android.animation.ValueAnimator
import android.app.Activity
import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.WindowManager

/**
 * Sanfte Auto-Helligkeit für den Lesemodus.
 *
 * Statt ständig nachzuregeln kennt sie nur vier Umgebungs-Zonen. Ein Wechsel braucht
 * einen deutlichen Sprung (Hysterese) und muss einige Sekunden anhalten, damit etwa
 * eine Hand über dem Sensor nichts auslöst. Die Anzeige wird nie heller als vom
 * System eingestellt, nur dunkler.
 */
class AmbientBrightnessController(private val activity: Activity) : SensorEventListener {

    private val sensorManager = activity.getSystemService(Context.SENSOR_SERVICE) as SensorManager
    private val lightSensor: Sensor? = sensorManager.getDefaultSensor(Sensor.TYPE_LIGHT)
    private val handler = Handler(Looper.getMainLooper())

    val hasSensor: Boolean
        get() = lightSensor != null

    private var enabled = false
    private var resumed = false
    private var listening = false
    private var userOverrode = false
    private var lastRawSystemBrightness: Int? = null

    private var latestLux: Float? = null
    private var smoothedLux = 0f
    private var firstSampleMs = 0L
    private var zone: Int? = null
    private var pendingDirection = 0
    private var pendingSinceMs = 0L

    private var animator: ValueAnimator? = null
    private var targetBrightness = NO_OVERRIDE

    private val tick = object : Runnable {
        override fun run() {
            evaluate()
            handler.postDelayed(this, TICK_MS)
        }
    }

    fun setEnabled(value: Boolean) {
        if (!value) {
            enabled = false
            userOverrode = false
            lastRawSystemBrightness = null
            update()
            animator?.cancel()
            animator = null
            targetBrightness = NO_OVERRIDE
            applyBrightness(NO_OVERRIDE)
            return
        }
        if (enabled) return
        enabled = true
        userOverrode = false
        lastRawSystemBrightness = rawSystemBrightness()
        update()
    }

    fun onResume() {
        resumed = true
        if (!enabled) {
            animator?.cancel()
            animator = null
            targetBrightness = NO_OVERRIDE
            applyBrightness(NO_OVERRIDE)
        }
        update()
    }

    fun onPause() {
        resumed = false
        animator?.cancel()
        animator = null
        if (!enabled) {
            targetBrightness = NO_OVERRIDE
            applyBrightness(NO_OVERRIDE)
        }
        update()
    }

    private fun update() {
        val shouldListen = enabled && resumed && lightSensor != null
        if (shouldListen == listening) return
        listening = shouldListen
        if (shouldListen) {
            latestLux = null
            zone = null
            pendingDirection = 0
            sensorManager.registerListener(this, lightSensor, SensorManager.SENSOR_DELAY_NORMAL)
            handler.postDelayed(tick, TICK_MS)
        } else {
            sensorManager.unregisterListener(this)
            handler.removeCallbacks(tick)
        }
    }

    override fun onSensorChanged(event: SensorEvent) {
        val lux = event.values.firstOrNull() ?: return
        if (latestLux == null) {
            smoothedLux = lux
            firstSampleMs = SystemClock.elapsedRealtime()
        }
        latestLux = lux
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit

    private fun evaluate() {
        if (!enabled || userOverrode) return

        // Dreht der Nutzer die Systemhelligkeit während einer Abdunklung manuell hoch,
        // übernimmt sofort wieder Android ohne Gegenregeln.
        val rawNow = rawSystemBrightness()
        val prevRaw = lastRawSystemBrightness
        if (targetBrightness != NO_OVERRIDE && prevRaw != null && rawNow > prevRaw + 2) {
            userOverrode = true
            animator?.cancel()
            animator = null
            targetBrightness = NO_OVERRIDE
            applyBrightness(NO_OVERRIDE)
            return
        }
        lastRawSystemBrightness = rawNow

        // Manche Sensoren melden nur Änderungen, daher wird im festen Takt geglättet.
        val lux = latestLux ?: return
        smoothedLux += SMOOTHING * (lux - smoothedLux)
        val now = SystemClock.elapsedRealtime()

        val current = zone
        if (current == null) {
            if (now - firstSampleMs >= INITIAL_MS) {
                switchZone(ZONE_BOUNDS.count { smoothedLux < it })
            }
            return
        }

        val candidate = candidateZone(current, smoothedLux)
        val direction = Integer.signum(candidate - current)
        if (direction != pendingDirection) {
            pendingDirection = direction
            pendingSinceMs = now
        }
        if (direction != 0 && now - pendingSinceMs >= STABLE_MS) {
            switchZone(candidate)
        } else {
            // Der Nutzer kann die Systemhelligkeit währenddessen weiter senken.
            val wanted = brightnessFor(current)
            if (wanted != targetBrightness) fadeTo(wanted)
        }
    }

    private fun candidateZone(current: Int, lux: Float): Int {
        var z = current
        while (z < ZONE_BOUNDS.size && lux < ZONE_BOUNDS[z] * DARKER_FACTOR) z++
        while (z > 0 && lux >= ZONE_BOUNDS[z - 1] * BRIGHTER_FACTOR) z--
        return z
    }

    private fun switchZone(next: Int) {
        zone = next
        pendingDirection = 0
        fadeTo(brightnessFor(next))
    }

    private fun brightnessFor(zoneIndex: Int): Float {
        val cap = ZONE_CAPS[zoneIndex] ?: return NO_OVERRIDE
        return minOf(cap, systemBrightness())
    }

    private fun rawSystemBrightness(): Int =
        Settings.System.getInt(activity.contentResolver, Settings.System.SCREEN_BRIGHTNESS, 128)

    private fun systemBrightness(): Float {
        return (rawSystemBrightness() / 255f).coerceIn(MIN_BRIGHTNESS, 1f)
    }

    private fun fadeTo(target: Float) {
        targetBrightness = target
        animator?.cancel()

        val override = activity.window.attributes.screenBrightness
        if (target == NO_OVERRIDE && override < 0f) return

        val from = if (override < 0f) systemBrightness() else override
        val to = if (target == NO_OVERRIDE) systemBrightness() else target

        animator = ValueAnimator.ofFloat(from, to).apply {
            duration = if (to < from) DIM_MS else BRIGHTEN_MS
            var cancelled = false
            addUpdateListener { applyBrightness(it.animatedValue as Float) }
            addListener(object : android.animation.AnimatorListenerAdapter() {
                override fun onAnimationCancel(animation: android.animation.Animator) {
                    cancelled = true
                }

                override fun onAnimationEnd(animation: android.animation.Animator) {
                    if (!cancelled && target == NO_OVERRIDE) applyBrightness(NO_OVERRIDE)
                }
            })
            start()
        }
    }

    private fun applyBrightness(value: Float) {
        val params = activity.window.attributes
        params.screenBrightness = value
        activity.window.attributes = params
    }

    private companion object {
        const val NO_OVERRIDE = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
        const val MIN_BRIGHTNESS = 0.02f
        const val TICK_MS = 500L
        const val SMOOTHING = 0.3f
        const val INITIAL_MS = 1000L
        const val STABLE_MS = 6000L
        const val DIM_MS = 1500L
        const val BRIGHTEN_MS = 800L
        const val DARKER_FACTOR = 0.7f
        const val BRIGHTER_FACTOR = 1.6f

        // Zonen: hell | gedämpft | dunkel | sehr dunkel (Grenzen in Lux)
        val ZONE_BOUNDS = floatArrayOf(120f, 15f, 2f)
        val ZONE_CAPS = arrayOf<Float?>(null, 0.45f, 0.20f, 0.06f)
    }
}
