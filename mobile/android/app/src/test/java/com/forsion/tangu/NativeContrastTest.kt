package com.forsion.tangu

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.compositeOver
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeContrastTest {
    @Test fun classicDarkModelDetailIsCheckedOverTheSelectedRow() {
        val theme = SheetTheme(true, 0xff2a292b.toInt(), 0xff323134.toInt(), 0xfff2efe8.toInt(),
            0xffaca59b.toInt(), 0, 0xfff8f7f6.toInt(), 0xff161018.toInt(), 0xffd99080.toInt())
        val scheme = theme.colorScheme()
        for (alpha in listOf(.10f, .12f)) {
            val fill = scheme.primary.copy(alpha = alpha)
            val paper = fill.compositeOver(scheme.surface)
            assertTrue(scheme.onSurfaceVariant.contrastOn(paper) < 4.5f)
            assertTrue(scheme.detailOn(fill).contrastOn(paper) >= 4.5f)
        }
    }

    @Test fun navigationAndSheetsStayReadableAgainstTheirOwnSurfaces() {
        for (dark in listOf(false, true)) {
            val bg = if (dark) 0xff1a1a1a.toInt() else 0xffdff1ea.toInt()
            val card = if (dark) 0xff2b2b2b.toInt() else 0xfffdfdfc.toInt()
            val text = if (dark) 0xffededed.toInt() else 0xff1c1c1c.toInt()
            for (ink in listOf(bg, card, 0xff466a50.toInt(), 0xff72b4c1.toInt())) {
                val theme = SheetTheme(dark, bg, card, text, text, text, bg, text, text, accentInk = ink)
                for (surface in listOf(Color(bg), Color(card))) {
                    val cell = CellColors(theme, surface)
                    val wash = cell.accent.copy(alpha = .15f).compositeOver(surface)
                    assertTrue(cell.selected.contrastOn(wash) >= 4.5f)
                }
                val scheme = theme.colorScheme()
                assertTrue(scheme.primary.contrastOn(scheme.surface) >= 4.5f)
                assertTrue(scheme.onPrimary.contrastOn(scheme.primary) >= 4.5f)
                assertTrue(scheme.onError.contrastOn(scheme.error) >= 4.5f)
            }
        }
    }
}
