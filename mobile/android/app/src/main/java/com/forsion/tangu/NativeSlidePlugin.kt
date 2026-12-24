package com.forsion.tangu

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Rect
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.view.Choreographer
import android.view.FrameMetrics
import android.view.MotionEvent
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.view.animation.PathInterpolator
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.widget.ImageView
import androidx.coordinatorlayout.widget.CoordinatorLayout
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.children
import androidx.lifecycle.Lifecycle
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.CapacitorPlugin
import java.io.File
import java.util.Locale
import kotlin.math.roundToInt

/**
 * The full-screen switch between a Space's list and its detail page, moved by the system instead of by the page's CSS
 * (page side: mobile/src/nativeSlide.ts, lcl/engine/pageSlide.ts). A trial: registered in side-by-side preview builds only.
 *
 * One slide: `capture` photographs the window's content and lays the picture over everything; the page changes state
 * underneath in one step (`run`); once the WebView has that state ready to draw, picture and live page travel together,
 * frame by frame, on the main thread, which the page's own work does not hold up. Distance, duration and curve are the
 * page's. "Live page" is every child of the WebView's parent at elevation 0: the WebView, the capsules, the dock. They
 * belong to their page and go with it; the notification banner (raised) stays where it is.
 *
 * ⚠️ Nothing may be left behind: `land` is the only way out, puts everything back and is safe to call at any time. It is
 *    also what the watchdog, a touch, a resize, leaving the foreground, a page reload and a dead renderer call.
 * ⚠️ The live page stays where it is, under the picture, until its new frame is there. Moved off screen before that, a
 *    WebView may stop producing frames and the callback never comes. When the frame is late the slide starts anyway:
 *    a board in the page's colour takes the live page's place and fades once the frame is there.
 */
@CapacitorPlugin(name = "NativeSlide")
class NativeSlidePlugin : Plugin() {
    private class Slide(val token: Int, val open: Boolean, val background: Int, val ms: Float, val stage: ViewGroup) {
        var cover: View? = null
        var board: View? = null
        var captureMs = 0f
        /** uptime ms: the picture is up / the page's new frame is there. */
        var coverAt = 0L
        var readyAt = 0L
        /** The live page moves along (its frame is there, and no board is standing in for it). */
        var joined = false
        var startNs = 0L
        var page = 0f
        var boarded = false
        var arrived = false
        var call: PluginCall? = null
        val inputAt = lastInputAt
    }

    private val main = Handler(Looper.getMainLooper())
    private var slide: Slide? = null
    private val waiting = ArrayList<() -> Unit>()
    /** uptime ms of the last landing: the window still shows the slide until its next frame. */
    private var landedAt = 0L
    private val frames by lazy { FrameLog() }

    private val pageListener = object : WebViewListener() {
        override fun onPageStarted(webView: WebView) { main.post { land("reload") } }
        override fun onRenderProcessGone(webView: WebView, detail: RenderProcessGoneDetail): Boolean { land("renderer"); return false }
    }
    private val resized = View.OnLayoutChangeListener { _, l, t, r, b, ol, ot, or, ob ->
        if (r - l != or - ol || b - t != ob - ot) main.post { land("resize") }
    }
    private val late = Runnable { slide?.let { if (it.startNs == 0L && !it.joined) { board(it); start(it) } } }
    private val watchdog = Runnable { land("watchdog") }

    override fun load() {
        bridge.addWebViewListener(pageListener)
        activity.window.addOnFrameMetricsAvailableListener(frames, frames.handler)
    }

    override fun handleOnPause() { land("paused") }
    override fun handleOnDestroy() {
        land("destroyed")
        bridge.removeWebViewListener(pageListener)
        try { activity.window.removeOnFrameMetricsAvailableListener(frames) } catch (_: IllegalArgumentException) {}
        frames.quit()
    }

    /** From the activity's touch dispatch, before anyone below sees the event. */
    fun touched(event: MotionEvent) {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> if (slide?.cover != null) land("touch")
            MotionEvent.ACTION_UP -> lastInputAt = event.eventTime
        }
    }

    /** A slide has the screen: a change of the native bars is part of the new page and is to be there at once. */
    val active get() = slide != null

    /** Runs `block` now, or after landing while the views are displaced (what they report about their position is off then). */
    fun whenStill(block: () -> Unit) { if (slide?.joined == true) waiting.add(block) else block() }

    // ── one slide ──

    @PluginMethod
    fun capture(call: PluginCall) {
        val token = call.getInt("token") ?: 0
        val open = call.getString("direction") == "open"
        val background = pageColor(call.getString("background"))
        val ms = (call.getFloat("ms") ?: 340f).coerceIn(50f, 5000f)
        main.post {
            land("replaced")
            val stage = bridge.webView?.parent as? ViewGroup
            val why = refusal(stage)
            if (why != null || stage == null) { refuse(call, why ?: "stage"); return@post }
            val s = Slide(token, open, background, ms, stage)
            slide = s
            main.postDelayed(watchdog, ms.toLong() + WATCHDOG_MS)
            // just landed: what the window shows is still the picture half way
            val settled = SystemClock.uptimeMillis() - landedAt > LANDED_MS
            afterFrames(if (settled) 0 else 2) {
                if (slide !== s) { refuse(call, "dropped"); return@afterFrames }
                grab(stage) { shot, took ->
                    if (slide !== s) { refuse(call, "dropped"); return@grab }
                    if (shot == null) { land("no picture"); refuse(call, "capture"); return@grab }
                    s.captureMs = took
                    s.cover = ImageView(activity).apply { setImageBitmap(shot); scaleType = ImageView.ScaleType.FIT_XY }.also { over(stage, it) }
                    s.coverAt = SystemClock.uptimeMillis()
                    stage.addOnLayoutChangeListener(resized)
                    main.postDelayed(late, LATE_MS)
                    call.resolve(JSObject().put("ok", true))
                }
            }
        }
    }

    @PluginMethod
    fun run(call: PluginCall) {
        val token = call.getInt("token")
        main.post {
            val s = slide
            if (s == null || s.token != token || s.cover == null) { call.resolve(); return@post }
            s.call = call
            // One frame for the bars to be drawn in their new state and to tell the page where they are: its frosted plates
            // are part of the frame waited for here.
            afterFrames(1) {
                if (slide !== s) return@afterFrames
                bridge.webView.postVisualStateCallback(s.token.toLong(), object : WebView.VisualStateCallback() {
                    override fun onComplete(requestId: Long) { if (slide === s) ready(s) }
                })
            }
        }
    }

    @PluginMethod
    fun settle(call: PluginCall) { main.post { land("settled"); call.resolve() } }

    private fun refuse(call: PluginCall, why: String) { call.resolve(JSObject().put("ok", false).put("why", why)) }

    private fun refusal(stage: ViewGroup?): String? = when {
        stage == null || stage.width <= 0 || stage.height <= 0 -> "stage"
        !activity.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED) -> "background"
        ViewCompat.getRootWindowInsets(stage)?.isVisible(WindowInsetsCompat.Type.ime()) == true -> "keyboard"
        !ValueAnimator.areAnimatorsEnabled() -> "reduced motion"
        else -> null
    }

    private fun ready(s: Slide) {
        s.readyAt = SystemClock.uptimeMillis()
        s.joined = true
        main.removeCallbacks(late)
        val board = s.board
        if (board == null) { start(s); return }
        place(s)
        board.animate().alpha(0f).setDuration(BOARD_FADE_MS).withEndAction { s.board = null; s.stage.removeView(board); if (s.arrived) land("done") }
    }

    private fun board(s: Slide) {
        s.boarded = true
        s.board = View(activity).apply { setBackgroundColor(s.background); translationX = if (s.open) s.stage.width.toFloat() else -s.stage.width.toFloat() }.also { over(s.stage, it) }
    }

    private fun start(s: Slide) {
        Choreographer.getInstance().postFrameCallback(object : Choreographer.FrameCallback {
            override fun doFrame(now: Long) {
                if (slide !== s) return
                if (s.startNs == 0L) s.startNs = now
                val t = ((now - s.startNs) / 1e6f / s.ms).coerceIn(0f, 1f)
                val away = s.stage.width * (1f - CURVE.getInterpolation(t))
                s.page = (if (s.open) away else -away).roundToInt().toFloat()
                place(s)
                if (t < 1f) Choreographer.getInstance().postFrameCallback(this)
                else { s.arrived = true; if (s.board == null) land("done") } // else: the board goes first (ready), or the watchdog
            }
        })
    }

    private fun place(s: Slide) {
        s.cover?.translationX = if (s.open) s.page - s.stage.width else s.page + s.stage.width
        s.board?.translationX = s.page
        if (s.joined) live(s).forEach { it.translationX = s.page }
    }

    private fun live(s: Slide) = s.stage.children.filter { it !== s.cover && it !== s.board && it.z == 0f }

    /** The end of a slide, whatever ended it: picture and board gone, everything back at 0. Nothing going on = nothing done. */
    private fun land(why: String) {
        val s = slide ?: return
        slide = null
        val end = System.nanoTime()
        main.removeCallbacks(late)
        main.removeCallbacks(watchdog)
        try {
            s.stage.removeOnLayoutChangeListener(resized)
            s.board?.let { it.animate().withEndAction(null).cancel(); s.stage.removeView(it) }
            s.cover?.let { s.stage.removeView(it) }
            s.stage.children.forEach { it.translationX = 0f }
        } finally {
            if (s.cover != null) landedAt = SystemClock.uptimeMillis()
            s.call?.resolve()
            val held = ArrayList(waiting)
            waiting.clear()
            held.forEach { it() }
        }
        if (s.cover != null) frames.report(
            "system", if (s.open) "open" else "back", s.inputAt, s.startNs, end,
            String.format(Locale.US, " capture=%.1f wait=%d board=%d end=%s", s.captureMs, if (s.readyAt > 0) s.readyAt - s.coverAt else -1, if (s.boarded) 1 else 0, why.replace(' ', '-')),
        )
    }

    private fun over(stage: ViewGroup, view: View) {
        view.outlineProvider = null
        view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        view.z = COVER_Z_DP * activity.resources.displayMetrics.density
        stage.addView(view, CoordinatorLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
    }

    private fun afterFrames(n: Int, block: () -> Unit) {
        if (n <= 0) block() else Choreographer.getInstance().postFrameCallback { main.post { afterFrames(n - 1, block) } }
    }

    /** `rgb(r, g, b)` / `rgba(r, g, b, a)` as computed styles write it. */
    private fun pageColor(css: String?): Int {
        val n = Regex("[0-9.]+").findAll(css ?: "").map { it.value.toFloatOrNull() ?: 0f }.toList()
        return if (css?.startsWith("rgb") == true && n.size >= 3) Color.rgb(n[0].roundToInt(), n[1].roundToInt(), n[2].roundToInt()) else Color.WHITE
    }

    /** The part of the window the page and its chrome fill. `done` runs on the main thread, null = could not be read. */
    private fun grab(stage: View, done: (Bitmap?, Float) -> Unit) {
        val at = IntArray(2).also { stage.getLocationInWindow(it) }
        val from = SystemClock.elapsedRealtimeNanos()
        try {
            val shot = Bitmap.createBitmap(stage.width, stage.height, Bitmap.Config.ARGB_8888)
            shot.setHasAlpha(false)
            PixelCopy.request(activity.window, Rect(at[0], at[1], at[0] + stage.width, at[1] + stage.height), shot, { result ->
                done(if (result == PixelCopy.SUCCESS) shot else null, (SystemClock.elapsedRealtimeNanos() - from) / 1e6f)
            }, main)
        } catch (_: Exception) { done(null, 0f) } catch (_: OutOfMemoryError) { done(null, 0f) } // no surface yet / no room
    }

    // ── instruments (mobile/scripts/slide-emu.cjs) ──

    /** A switch the page moved itself: when its transition started and ended (wall clock, ms). */
    @PluginMethod
    fun mark(call: PluginCall) {
        val shift = System.nanoTime() - System.currentTimeMillis() * 1_000_000L
        val start = (call.getDouble("start") ?: 0.0) * 1e6 + shift
        val end = (call.getDouble("end") ?: 0.0) * 1e6 + shift
        frames.report("page", call.getString("direction") ?: "?", lastInputAt, start.toLong(), end.toLong(), "")
        call.resolve()
    }

    /** How long a capture takes here, `n` times, and (`save`) the last one as a PNG in the app's external files. */
    @PluginMethod
    fun probe(call: PluginCall) {
        val times = JSArray()
        var left = (call.getInt("n") ?: 10).coerceIn(1, 100)
        val save = call.getBoolean("save") == true
        fun next() {
            val stage = bridge.webView?.parent as? View
            if (stage == null || stage.width <= 0) { call.reject("no stage", "CAPTURE_FAILED"); return }
            grab(stage) { shot, ms ->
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

    /** What is displaced or left over right now; all zero at rest. */
    @PluginMethod
    fun residue(call: PluginCall) {
        main.post {
            val stage = bridge.webView?.parent as? ViewGroup
            call.resolve(JSObject().put("active", active).put("shifted", stage?.children?.count { it.translationX != 0f } ?: -1)
                .put("covers", stage?.children?.count { it is ImageView } ?: -1).put("held", waiting.size))
        }
    }

    /** The window's own frame records, whoever moved things. One log line per switch. */
    private class FrameLog : Window.OnFrameMetricsAvailableListener {
        private val thread = HandlerThread("slide-frames").apply { start() }
        val handler = Handler(thread.looper)
        private val seen = ArrayDeque<Long>() // vsync of each frame drawn, ns
        private var lost = 0

        override fun onFrameMetricsAvailable(window: Window, metrics: FrameMetrics, dropped: Int) {
            lost += dropped
            seen.addLast(metrics.getMetric(FrameMetrics.VSYNC_TIMESTAMP))
            while (seen.size > 400) seen.removeFirst()
        }

        /** `start` = the first frame of the motion on its own clock, for both ways of moving; `lift` = finger up → that. */
        fun report(by: String, direction: String, inputAt: Long, start: Long, end: Long, more: String) {
            handler.postDelayed({
                val lift = if (start > 0) start / 1_000_000 - inputAt else -1
                // half a frame of slack at both ends: the page's clock and the window's are read apart
                val inside = if (start > 0) seen.filter { it >= start - SLACK_NS && it <= end + SLACK_NS } else emptyList()
                val gaps = inside.zipWithNext { a, b -> (b - a) / 1e6 }
                Log.i(TAG, String.format(
                    Locale.US, "by=%s dir=%s lift=%d ms=%.0f frames=%d maxGap=%.1f over25=%d lost=%d%s",
                    by, direction, lift, if (start > 0) (end - start) / 1e6 else 0.0, inside.size, gaps.maxOrNull() ?: 0.0, gaps.count { it > 25 }, lost, more,
                ))
                lost = 0
            }, 200)
        }

        fun quit() { thread.quitSafely() }
    }

    companion object {
        /** uptime ms of the last finger up or system back: what a switch's delay is counted from. */
        @JvmStatic var lastInputAt = 0L
        private const val TAG = "ForsionSlide"
        /** The page's own curve (lcl singleColumn.css, --mb-ease). */
        private val CURVE = PathInterpolator(0.32f, 0.72f, 0f, 1f)
        /** Above the bar and the dock (0), below the notification banner (16). */
        private const val COVER_Z_DP = 12f
        private const val LATE_MS = 120L
        private const val WATCHDOG_MS = 1150L
        private const val BOARD_FADE_MS = 120L
        private const val LANDED_MS = 50L
        private const val SLACK_NS = 8_000_000L
    }
}
