package com.forsion.tangu

import android.graphics.Bitmap
import android.graphics.Rect
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.PixelCopy
import android.view.View
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File

@CapacitorPlugin(name = "NativeSlide")
class NativeSlidePlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())

    /** The part of the window the page and its chrome fill. `done` runs on the main thread, null = could not be read. */
    private fun grab(done: (Bitmap?, Float) -> Unit) {
        val stage = bridge.webView?.parent as? View
        if (stage == null || stage.width <= 0 || stage.height <= 0) return done(null, 0f)
        val at = IntArray(2).also { stage.getLocationInWindow(it) }
        val from = SystemClock.elapsedRealtimeNanos()
        try {
            val shot = Bitmap.createBitmap(stage.width, stage.height, Bitmap.Config.ARGB_8888)
            PixelCopy.request(activity.window, Rect(at[0], at[1], at[0] + stage.width, at[1] + stage.height), shot, { result ->
                done(if (result == PixelCopy.SUCCESS) shot else null, (SystemClock.elapsedRealtimeNanos() - from) / 1e6f)
            }, main)
        } catch (e: Exception) { done(null, 0f) } // no surface yet, or out of memory
    }

    /** Harness: how long a capture takes here, `n` times, and (`save`) the last one as a PNG in the app's external files. */
    @PluginMethod
    fun probe(call: PluginCall) {
        val times = JSArray()
        var left = (call.getInt("n") ?: 10).coerceIn(1, 100)
        val save = call.getBoolean("save") == true
        fun next() {
            grab { shot, ms ->
                if (shot == null) { call.reject("capture failed", "CAPTURE_FAILED"); return@grab }
                times.put(Math.round(ms * 10) / 10.0)
                if (--left > 0) { shot.recycle(); main.postDelayed({ next() }, 60); return@grab }
                val out = JSObject().put("ms", times).put("w", shot.width).put("h", shot.height)
                if (save) {
                    val file = File(activity.getExternalFilesDir(null), "slide-probe.png")
                    file.outputStream().use { shot.compress(Bitmap.CompressFormat.PNG, 100, it) }
                    out.put("file", file.path)
                }
                call.resolve(out)
            }
        }
        main.post { next() }
    }
}
