package com.forsion.tangu

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PenButtonsTest {
    private val seen = mutableListOf<String>()
    private val buttons = PenButtons { id, down -> seen += if (down) "+$id" else "-$id" }

    @Test fun motionReportsEachChangeOnce() {
        // The stylus bit, usually together with the right mouse button's for older apps; then that bit alone.
        for (state in listOf(0, 34, 34, 2, 0, 0)) buttons.motion(state)
        assertEquals(listOf("+primary", "-primary"), seen)
    }

    @Test fun secondButtonIsItsOwn() {
        for (state in listOf(32, 96, 64, 0)) buttons.motion(state)
        assertEquals(listOf("+primary", "+secondary", "-primary", "-secondary"), seen)
    }

    @Test fun aPenThatReportsBothWaysMakesOnePress() {
        buttons.key("primary", true)
        buttons.motion(32)
        buttons.key("primary", false)
        buttons.motion(0)
        assertEquals(listOf("+primary", "-primary"), seen)
    }

    @Test fun clearReleasesWhatIsHeld() {
        buttons.motion(32)
        buttons.clear()
        buttons.clear()
        assertEquals(listOf("+primary", "-primary"), seen)
    }

    @Test fun keysOfAPenOnly() {
        val keyboard = 0x101
        val stylus = 0x4002
        assertEquals("primary", PenButtons.ofKey(308, keyboard, null, false))
        assertEquals("secondary", PenButtons.ofKey(309, keyboard, null, false))
        assertEquals("primary", PenButtons.ofKey(92, keyboard or stylus, "digitizer", false))
        assertEquals("secondary", PenButtons.ofKey(93, keyboard, "Xiaomi Smart Pen", false))
        assertNull(PenButtons.ofKey(92, keyboard, "Bluetooth Keyboard", true))
        assertNull(PenButtons.ofKey(92, keyboard, "Opener Remote", false))
        assertNull(PenButtons.ofKey(92, keyboard, "Pen Keyboard", true))
        assertNull(PenButtons.ofKey(24, keyboard or stylus, "Xiaomi Smart Pen", false))
    }
}
