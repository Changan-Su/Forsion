package com.forsion.tangu

import android.os.Handler
import android.os.Looper
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin

/**
 * The stylus buttons, for the whiteboard (page side: mobile/src/penButton.ts). The page cannot see them all itself: a
 * WebView drops a press while the pen is away from the screen and knows nothing of pens that report the button as a key.
 *
 * AppActivity hands every event here first. Motion events are only watched and go on unchanged; a pen's key is taken
 * while a board listens (page down would also scroll the board) and left alone otherwise. Same on every Android version;
 * a pen whose button only its maker's own app can read sends nothing.
 */
@CapacitorPlugin(name = "PenButton")
class PenButtonPlugin : Plugin() {
    @Volatile private var listening = false
    private val buttons = PenButtons { id, down -> notifyListeners("button", JSObject().put("id", id).put("down", down)) }

    private val main = Handler(Looper.getMainLooper())
    private val left = Runnable { buttons.motion(0) }

    @PluginMethod
    fun listen(call: PluginCall) {
        val on = call.getBoolean("on") ?: false
        activity.runOnUiThread {
            listening = on
            if (!on) buttons.clear()
            call.resolve()
        }
    }

    fun motion(event: MotionEvent) {
        if (!listening) return
        val pen = (0 until event.pointerCount).any { event.getToolType(it) == MotionEvent.TOOL_TYPE_STYLUS }
        if (!pen) return
        main.removeCallbacks(left)
        buttons.motion(event.buttonState)
        // Taken out of range with the button held: nothing reports the release. A tip that lands also leaves hover first,
        // and its touch follows at once.
        if (event.actionMasked == MotionEvent.ACTION_HOVER_EXIT && event.buttonState != 0) main.postDelayed(left, OUT_OF_RANGE_MS)
    }

    /** True = taken. */
    fun key(event: KeyEvent): Boolean {
        if (!listening || (event.action != KeyEvent.ACTION_DOWN && event.action != KeyEvent.ACTION_UP)) return false
        val device = event.device
        val id = PenButtons.ofKey(event.keyCode, event.source or (device?.sources ?: 0), device?.name, device?.keyboardType == InputDevice.KEYBOARD_TYPE_ALPHABETIC) ?: return false
        buttons.key(id, event.action == KeyEvent.ACTION_DOWN)
        return true
    }

    override fun handleOnPause() = buttons.clear()

    private companion object {
        const val OUT_OF_RANGE_MS = 200L
    }
}
