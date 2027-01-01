package com.forsion.tangu

/**
 * Which stylus button is down, from everything the system reports (no Android types, so it runs in a plain JVM test).
 *
 * A pen reports its button in one of two ways, some in both: as the button state of its own motion events (touching or
 * hovering), or as a key from a keyboard-like device (pens paired over Bluetooth). The two are merged, so a pen that
 * reports both makes one press.
 */
class PenButtons(private val changed: (id: String, down: Boolean) -> Unit) {
    private var motion = emptySet<String>()
    private var keys = emptySet<String>()
    private var last = emptySet<String>()

    fun motion(buttonState: Int) {
        motion = ofMotion(buttonState)
        publish()
    }

    fun key(id: String, down: Boolean) {
        keys = if (down) keys + id else keys - id
        publish()
    }

    /** Releases everything: no board listens, or the window went away and the releases will not arrive. */
    fun clear() {
        motion = emptySet()
        keys = emptySet()
        publish()
    }

    private fun publish() {
        val now = motion + keys
        val before = last
        last = now
        for (id in before - now) changed(id, false)
        for (id in now - before) changed(id, true)
    }

    companion object {
        const val PRIMARY = "primary"
        const val SECONDARY = "secondary"

        // MotionEvent.BUTTON_*. Since Android 6 the stylus buttons have bits of their own; older systems and some
        // digitizers report them as the right and the middle mouse button.
        private const val RIGHT = 1 shl 1
        private const val MIDDLE = 1 shl 2
        private const val STYLUS_PRIMARY = 1 shl 5
        private const val STYLUS_SECONDARY = 1 shl 6

        // InputDevice.SOURCE_STYLUS; SOURCE_BLUETOOTH_STYLUS contains it.
        private const val SOURCE_STYLUS = 0x4002

        private val PEN_NAME = Regex("""\b(pen|pencil|stylus)\b|smart ?pen|触控笔|手写笔""", RegexOption.IGNORE_CASE)

        fun ofMotion(buttonState: Int): Set<String> = buildSet {
            if (buttonState and (STYLUS_PRIMARY or RIGHT) != 0) add(PRIMARY)
            if (buttonState and (STYLUS_SECONDARY or MIDDLE) != 0) add(SECONDARY)
        }

        /**
         * The button a key stands for, or null for a key that is not a pen's. KEYCODE_STYLUS_BUTTON_* (308 to 311) say so
         * themselves. Page up and page down count only from a pen: paired pens without those key codes send them, and so
         * does every keyboard.
         */
        fun ofKey(keyCode: Int, sources: Int, deviceName: String?, hasLetters: Boolean): String? = when (keyCode) {
            308 -> PRIMARY
            309, 310, 311 -> SECONDARY
            92, 93 -> {
                val pen = sources and SOURCE_STYLUS == SOURCE_STYLUS || (!hasLetters && deviceName != null && PEN_NAME.containsMatchIn(deviceName))
                if (!pen) null else if (keyCode == 92) PRIMARY else SECONDARY
            }
            else -> null
        }
    }
}
