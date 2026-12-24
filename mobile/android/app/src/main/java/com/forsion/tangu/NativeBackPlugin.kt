package com.forsion.tangu

import android.annotation.SuppressLint
import android.graphics.Rect
import android.os.SystemClock
import android.view.MotionEvent
import android.widget.Toast
import androidx.activity.BackEventCompat
import androidx.activity.OnBackPressedCallback
import androidx.core.view.ViewCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import kotlin.math.roundToInt

/**
 * The system back gesture as it happens, and the "back again to exit" hint (page side: mobile/src/nativeBack.ts).
 *
 * What a back does is decided in the page (MobileRoot's chain, on Capacitor's `backButton`). This plugin only adds what
 * that event cannot carry: where the gesture is while the finger is still down. Since Android 14 the system tells an
 * app that opted in (`enableOnBackInvokedCallback`) when an edge swipe starts, how far it went and whether it was
 * abandoned; the page draws that as the same in-between state its own horizontal drag has. Older systems (and the back
 * key) never call the three progress methods: there a back is one event at release, exactly as before.
 *
 * While a drawing tool is on, the page also names the stretches of the left and right edge that belong to the canvas
 * (`edges`; mobile/src/boardEdge.ts decides which): a swipe there is a stroke, not a back. Android 10 and later only, at
 * most 200 dp per edge; what a back over a stroke does everywhere else is the page's answer, on every version.
 *
 * ⚠️ The callback is added after the activity is created, not in `load()`: plugins registered by AppActivity load
 *    before Capacitor's own, and the dispatcher asks the callback added last. Added in `load()`, Capacitor's App
 *    callback would sit on top and this one would never hear a gesture.
 * ⚠️ A completed back is handed on to the callback below (Capacitor's) instead of being answered here: one place
 *    decides what a back does, and a page that has not attached its listener yet keeps Capacitor's fallback.
 */
@CapacitorPlugin(name = "NativeBack")
class NativeBackPlugin : Plugin() {
    private val callback = object : OnBackPressedCallback(true) {
        override fun handleOnBackStarted(backEvent: BackEventCompat) { slide?.gestureStarted(); gesture("start", backEvent) }
        override fun handleOnBackProgressed(backEvent: BackEventCompat) = gesture("progress", backEvent)
        override fun handleOnBackCancelled() {
            slide?.gestureEnded(false)
            notifyListeners("gesture", JSObject().put("phase", "cancel"))
        }
        override fun handleOnBackPressed() {
            NativeSlidePlugin.lastInputAt = SystemClock.uptimeMillis()
            slide?.gestureEnded(true)
            isEnabled = false
            try { activity.onBackPressedDispatcher.onBackPressed() } finally { isEnabled = true }
        }
    }

    /** Follows the gesture itself when the page has given it this back (preview builds only, see NativeSlidePlugin). */
    private val slide get() = bridge.getPlugin("NativeSlide")?.instance as? NativeSlidePlugin

    /** Stretches of each edge given to the page, as fractions of the page's height. Main thread only. */
    private var left = emptyList<ClosedFloatingPointRange<Double>>()
    private var right = emptyList<ClosedFloatingPointRange<Double>>()
    private var resumed = true
    private var pageTouched = false

    @SuppressLint("ClickableViewAccessibility") // watches, never consumes
    override fun load() {
        bridge.webView.post { activity.onBackPressedDispatcher.addCallback(activity, callback) }
        bridge.webView.setOnTouchListener { _, event ->
            if (event.actionMasked == MotionEvent.ACTION_DOWN) pageTouched = true
            false
        }
        bridge.webView.addOnLayoutChangeListener { _, l, t, r, b, ol, ot, or, ob ->
            if (r - l != or - ol || b - t != ob - ot) applyEdges()
        }
    }

    /** Around the activity's own dispatch: tells the page about a finger that came down on the native bars, which it
     *  cannot see. Without it a stroke the system cancelled would still count at the next back. */
    fun dispatching(event: MotionEvent, dispatch: () -> Boolean): Boolean {
        if (event.actionMasked != MotionEvent.ACTION_DOWN) return dispatch()
        pageTouched = false
        val handled = dispatch()
        if (!pageTouched) notifyListeners("gesture", JSObject().put("phase", "elsewhere"))
        return handled
    }

    @PluginMethod
    fun edges(call: PluginCall) {
        val l = ranges(call.getArray("left"))
        val r = ranges(call.getArray("right"))
        activity.runOnUiThread {
            left = l
            right = r
            applyEdges()
            call.resolve()
        }
    }

    private fun ranges(list: JSArray?): List<ClosedFloatingPointRange<Double>> =
        (0 until (list?.length() ?: 0)).mapNotNull { i ->
            val o = list?.optJSONObject(i) ?: return@mapNotNull null
            val top = o.optDouble("top")
            val bottom = o.optDouble("bottom")
            if (top >= 0 && bottom <= 1 && top < bottom) top..bottom else null
        }

    override fun handleOnPause() { resumed = false; applyEdges() }
    override fun handleOnResume() { resumed = true; applyEdges() }

    private fun applyEdges() {
        val view = bridge.webView ?: return
        val depth = (EDGE_DP * activity.resources.displayMetrics.density).roundToInt()
        fun rects(ranges: List<ClosedFloatingPointRange<Double>>, x: Int) = ranges.map {
            Rect(x, (it.start * view.height).roundToInt(), x + depth, (it.endInclusive * view.height).roundToInt())
        }
        ViewCompat.setSystemGestureExclusionRects(
            view, if (resumed) rects(left, 0) + rects(right, view.width - depth) else emptyList()
        )
    }

    private companion object {
        /** Deeper than the strip the system watches at its most sensitive setting (about 40 dp). */
        const val EDGE_DP = 48
    }

    /** `x` = where the finger is across the page, 0 (left edge) … 1; `edge` = the screen edge the swipe came in from. */
    private fun gesture(phase: String, event: BackEventCompat) {
        val width = bridge.webView?.width ?: 0
        if (width <= 0) return
        val x = (event.touchX / width).coerceIn(0f, 1f)
        val right = event.swipeEdge == BackEventCompat.EDGE_RIGHT
        if (phase == "progress") slide?.gestureMoved(if (right) 1f - x else x)
        notifyListeners(
            "gesture",
            JSObject().put("phase", phase)
                .put("edge", if (right) "right" else "left")
                .put("x", x.toDouble())
        )
    }

    /** A short system toast: the page's answer to a back on the start page ("back again to exit"). Text is the page's. */
    @PluginMethod
    fun hint(call: PluginCall) {
        val text = call.getString("text")?.take(80)
        if (text.isNullOrBlank()) { call.reject("text is required", "INVALID_TEXT"); return }
        activity.runOnUiThread {
            Toast.makeText(activity, text, Toast.LENGTH_SHORT).show()
            call.resolve()
        }
    }
}
