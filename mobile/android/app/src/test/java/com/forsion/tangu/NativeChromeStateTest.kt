package com.forsion.tangu

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class NativeChromeStateTest {
    private val theme = """{"dark":false,"background":"#FFF8F7F6","surface":"#FFFFFFFF","text":"#FF202124","muted":"#FF6E7076","border":"#1A000000","accent":"#FF4D8794","onAccent":"#FFFFFFFF","danger":"#FFD04040"}"""
    private val icon = """{"kind":"vector","viewBox":[0,0,24,24],"strokeWidth":2,"paths":[{"d":"M18 6 6 18","fill":false,"stroke":true}]}"""
    private fun shell(spaces: String?) = JSONObject("""{
      "mode":"shell","title":"Chat","left":true,"right":false,"tabCount":2,
      "labels":{"left":"Left","right":"Right","tabs":"Tabs","more":"More"},"theme":$theme
      ${if (spaces != null) ""","spaces":$spaces""" else ""}
    }""")

    @Test fun shellCarriesSpacesForTheBottomBar() {
        val s = ChromeState.parse(shell("""[{"id":"home","label":"Home","active":false,"icon":$icon},{"id":"tangu","label":"Tangu","active":true}]"""))
        assertTrue(s.spaceBar)
        assertEquals(listOf("home", "tangu"), s.spaces.map { it.id })
        assertTrue(s.spaces[1].active)
        assertTrue(s.spaces[0].icon is NativeIconSpec.Vector)
    }

    private fun nine(mark: (Int) -> String) = (0 until 9).joinToString(",", "[", "]") { """{"id":"s$it","label":"S$it","active":${it == 8}${mark(it)}}""" }

    @Test fun dockHoldsEverySpaceWhileTheyFitAndThePinnedFourBeyondThat() {
        // five fit as they are — whatever is pinned
        val five = ChromeState.parse(shell("""[{"id":"a","label":"A"},{"id":"b","label":"B","pinned":true},{"id":"c","label":"C"},{"id":"d","label":"D"},{"id":"e","label":"E"}]"""))
        assertEquals(listOf("a", "b", "c", "d", "e"), five.dock.map { it.id })
        assertTrue(five.more.isEmpty())
        // nine: the pinned ones in list order, four at most; the rest behind "all"
        val nine = ChromeState.parse(shell(nine { if (it in setOf(0, 2, 3, 5, 8)) ""","pinned":true""" else "" }))
        assertEquals(listOf("s0", "s2", "s3", "s5"), nine.dock.map { it.id })
        assertEquals(listOf("s1", "s4", "s6", "s7", "s8"), nine.more.map { it.id })
        assertTrue(nine.more.any { it.active })
        // a page that marks none (an older bundle) still gets a dock: the first four
        val unmarked = ChromeState.parse(shell(nine { "" }))
        assertEquals(listOf("s0", "s1", "s2", "s3"), unmarked.dock.map { it.id })
        assertEquals(5, unmarked.more.size)
        // fewer pinned than cells: only those — the dock never fills itself up with Spaces the user did not choose
        assertEquals(listOf("s0", "s6"), ChromeState.parse(shell(nine { if (it == 0 || it == 6) ""","pinned":true""" else "" })).dock.map { it.id })
    }

    @Test fun allCellsDotIsTheMostPressingOneBehindIt() {
        fun badge(kind: String) = ""","badge":{"kind":"$kind","label":"$kind"}"""
        val s = ChromeState.parse(shell(nine { when (it) { 1 -> badge("attention"); 5 -> badge("unread"); 6 -> badge("running"); else -> "" } }))
        assertEquals(ChromeBadge.Kind.RUNNING, s.moreBadge!!.kind) // s1's (waiting) is in the dock: it shows its own
        assertNull(ChromeState.parse(shell(nine { "" })).moreBadge)
        assertEquals(ChromeBadge.Kind.ATTENTION, ChromeState.parse(shell(nine { when (it) { 4 -> badge("unread"); 7 -> badge("attention"); else -> "" } })).moreBadge!!.kind)
    }

    @Test fun shellMayNameTheAllCellASearchButtonAndASecondTitlePart() {
        val plain = ChromeState.parse(shell(null))
        assertEquals(listOf("", "", ""), listOf(plain.allLabel, plain.search, plain.titleSub))
        assertFalse(plain.titleTap)
        val s = ChromeState.parse(shell(null).put("allLabel", "All").put("search", "Search").put("titleSub", "Cloud").put("titleTap", true)
            .put("icons", JSONObject("""{"all":$icon,"search":$icon,"titleMore":$icon}""")))
        assertEquals(listOf("All", "Search", "Cloud"), listOf(s.allLabel, s.search, s.titleSub))
        assertTrue(s.titleTap)
        assertTrue(s.icons.all is NativeIconSpec.Vector && s.icons.search is NativeIconSpec.Vector && s.icons.titleMore is NativeIconSpec.Vector)
        for (action in listOf("search", "title", "spacesAll")) assertTrue(action in ChromeState.ACTIONS)
        assertThrows(IllegalArgumentException::class.java) { ChromeState.parse(shell(null).put("titleTap", "yes")) }
        assertThrows(IllegalArgumentException::class.java) { ChromeState.parse(shell(null).put("allLabel", "x".repeat(129))) }
    }

    @Test fun directChatContactAndChipAreCosmetic() {
        val plain = ChromeState.parse(shell(null))
        assertNull(plain.titleAvatar); assertFalse(plain.titleStack); assertEquals("", plain.chip); assertFalse(plain.chipDot)
        val s = ChromeState.parse(shell(null).put("titleStack", true).put("titleAvatar", JSONObject("""{"label":"Profile","icon":{"kind":"text","text":"X"}}"""))
            .put("chip", JSONObject("""{"label":"Topics 3","dot":true}""")))
        assertEquals("Profile", s.titleAvatar!!.label); assertTrue(s.titleStack); assertEquals("Topics 3", s.chip); assertTrue(s.chipDot)
        assertTrue("chip" in ChromeState.ACTIONS)
        // a malformed avatar draws none instead of refusing the bar
        assertNull(ChromeState.parse(shell(null).put("titleAvatar", JSONObject("""{"label":"${"x".repeat(200)}"}"""))).titleAvatar)
    }

    @Test fun noBarWithoutAChoiceOrOutsideTheShell() {
        assertFalse(ChromeState.parse(shell(null)).spaceBar)
        assertFalse(ChromeState.parse(shell("""[{"id":"only","label":"Only","active":true}]""")).spaceBar)
        val page = ChromeState.parse(JSONObject("""{"mode":"page","title":"Settings","back":"Back","theme":$theme,"spaces":[{"id":"a","label":"A"},{"id":"b","label":"B"}]}"""))
        assertFalse(page.spaceBar)
    }

    /** Minimal PNG head (signature + IHDR declaring [w]×[h]) padded with [extra] bytes, as base64. */
    private fun png(w: Int, h: Int, extra: Int = 40): String {
        val b = java.io.ByteArrayOutputStream()
        b.write(byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13))
        b.write("IHDR".toByteArray())
        for (v in listOf(w, h)) b.write(byteArrayOf((v ushr 24).toByte(), (v ushr 16).toByte(), (v ushr 8).toByte(), v.toByte()))
        b.write(ByteArray(extra))
        return java.util.Base64.getEncoder().encodeToString(b.toByteArray())
    }

    @Test fun accountAvatarIsOptionalAndItsPictureIsCheckedBeforeAnyDecode() {
        assertEquals(null, ChromeState.parse(shell(null)).account)
        fun withAccount(account: String) = shell(null).put("account", JSONObject(account))
        val letter = ChromeState.parse(withAccount("""{"label":"Ada","icon":{"kind":"text","text":"A"}}""")).account!!
        assertEquals("Ada", letter.label)
        assertTrue(letter.icon is NativeIconSpec.Text)
        assertEquals("", letter.png)
        assertTrue("account" in ChromeState.ACTIONS)
        // a real PNG (the emulator harness fixture: 8×8) and the size JS sends (96×96) are kept as they are
        val real = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR42mP4z/AfK2IYWhIA0ad/gQofP30AAAAASUVORK5CYII="
        assertEquals(real, ChromeState.parse(withAccount("""{"label":"Ada","png":"$real"}""")).account!!.png)
        assertEquals(png(96, 96), ChromeState.usablePng(png(96, 96)))
        assertEquals(png(512, 512), ChromeState.usablePng(png(512, 512)))
        // unusable pictures are dropped — the bar still renders (with the initial): the avatar is cosmetic
        val dropped = listOf(
            png(513, 96), png(96, 16384), png(16384, 16384), // a few KB can declare gigabytes of pixels
            png(0, 96), png(-1, 96),
            "data:image/png;base64,AAAA", "iVBORw0KGgo=", // not base64 / too short to hold a header
            java.util.Base64.getEncoder().encodeToString(ByteArray(64) { 0x41 }), // base64, not a PNG
            "A".repeat(ChromeState.MAX_AVATAR_CHARS + 4),
        )
        for (bad in dropped) assertEquals("kept: ${bad.take(40)}", "", ChromeState.usablePng(bad))
        val state = ChromeState.parse(withAccount("""{"label":"Ada","icon":{"kind":"text","text":"A"},"png":"${png(16384, 16384)}"}"""))
        assertEquals("", state.account!!.png)
        assertTrue(state.account!!.icon is NativeIconSpec.Text)
        assertEquals("", ChromeState.parse(withAccount("""{"label":"Ada","png":42}""")).account!!.png)
        // the label stays strict, like every other string of the bar
        assertThrows(IllegalArgumentException::class.java) { ChromeState.parse(withAccount("""{"label":"${"x".repeat(129)}"}""")) }
        // the avatar belongs to the shell: a page has none
        val page = JSONObject("""{"mode":"page","title":"Settings","back":"Back","theme":$theme}""").put("account", JSONObject("""{"label":"Ada"}"""))
        assertEquals(null, ChromeState.parse(page).account)
    }

    @Test fun spacePictureIsOptionalAndCheckedLikeTheAvatar() {
        val real = png(72, 72)
        val s = ChromeState.parse(shell("""[
          {"id":"home","label":"Home","active":true,"icon":$icon},
          {"id":"studio","label":"Studio","icon":$icon,"png":"$real"},
          {"id":"bomb","label":"Bomb","icon":$icon,"png":"${png(16384, 16384)}"},
          {"id":"odd","label":"Odd","png":42}
        ]"""))
        assertEquals("", s.spaces[0].png) // no picture: the line icon
        assertEquals(real, s.spaces[1].png)
        assertTrue(s.spaces[1].icon is NativeIconSpec.Vector) // the line icon travels along: drawn until / unless the picture decodes
        assertEquals("", s.spaces[2].png) // dropped, never decoded — and the bar still renders with its line icon
        assertTrue(s.spaces[2].icon is NativeIconSpec.Vector)
        assertEquals("", s.spaces[3].png)
        assertEquals(4, s.spaces.size)
    }

    @Test fun spaceBadgeIsOptionalAndAnUnknownKindDrawsNothing() {
        val s = ChromeState.parse(shell("""[
          {"id":"home","label":"Home"},
          {"id":"tangu","label":"Tangu","active":true,"badge":{"kind":"attention","label":"Waiting for you"}},
          {"id":"inbox","label":"Inbox","badge":{"kind":"unread","label":"Unread"}},
          {"id":"run","label":"Run","badge":{"kind":"running"}},
          {"id":"later","label":"Later","badge":{"kind":"sparkles","label":"New"}},
          {"id":"odd","label":"Odd","badge":"unread"}
        ]"""))
        assertNull(s.spaces[0].badge)
        assertEquals(ChromeBadge(ChromeBadge.Kind.ATTENTION, "Waiting for you"), s.spaces[1].badge)
        assertEquals(ChromeBadge.Kind.UNREAD, s.spaces[2].badge?.kind)
        assertEquals(ChromeBadge(ChromeBadge.Kind.RUNNING, ""), s.spaces[3].badge) // no label = a silent dot, still drawn
        assertNull(s.spaces[4].badge) // a kind this build does not know: no dot, the bar itself still renders
        assertNull(s.spaces[5].badge) // not an object
        assertEquals(6, s.spaces.size)
    }

    /**
     * A phone's fixed dock (Home · Chats · Notes · Apps · Me, 2026-11-19): five pinned cells, so every build draws all five and
     * no "all" cell; the Apps / Me cells are pages, not Spaces, and a launcher behind them sends a "notice" dot (an older
     * build drops that kind and still draws the cell).
     */
    @Test fun aPhonesFixedDockIsFiveCellsWithNoticeDots() {
        val s = ChromeState.parse(shell("""[
          {"id":"home","label":"Home","active":true,"pinned":true},
          {"id":"tangu","label":"Chats","pinned":true,"badge":{"kind":"running","label":"A session is running"}},
          {"id":"amadeus","label":"Notes","pinned":true},
          {"id":"@apps","label":"Apps","pinned":true,"badge":{"kind":"unread","label":"Unread"}},
          {"id":"@me","label":"Me","pinned":true,"badge":{"kind":"notice","label":"1 to claim"}}
        ]"""))
        assertEquals(listOf("home", "tangu", "amadeus", "@apps", "@me"), s.dock.map { it.id })
        assertTrue(s.more.isEmpty()) // no "all" cell
        assertEquals(ChromeBadge(ChromeBadge.Kind.NOTICE, "1 to claim"), s.spaces[4].badge)
        assertEquals(ChromeBadge.Kind.UNREAD, s.spaces[3].badge?.kind)
    }

    /** "More" carries a dot only when the page says so; an older page never sends the field. Cosmetic: a bad label
     *  still draws the dot (unannounced) and never refuses the bar. Pages have no "more" button. */
    @Test fun moreDotIsOptionalAndItsLabelIsWhatAReaderSays() {
        assertNull(ChromeState.parse(shell(null)).moreDot)
        assertEquals("1 to claim", ChromeState.parse(shell(null).put("moreDot", JSONObject().put("label", "1 to claim"))).moreDot)
        assertEquals("", ChromeState.parse(shell(null).put("moreDot", JSONObject())).moreDot)
        assertEquals("", ChromeState.parse(shell(null).put("moreDot", JSONObject().put("label", "x".repeat(129)))).moreDot)
        assertNull(ChromeState.parse(shell(null).put("moreDot", true)).moreDot) // not an object
        val page = JSONObject("""{"mode":"page","title":"Settings","back":"Back","theme":$theme}""").put("moreDot", JSONObject().put("label", "x"))
        assertNull(ChromeState.parse(page).moreDot)
    }

    /** On a phone "more" is the page's own menu: only an explicit `false` takes the button away. An older page never
     *  sends the field and keeps the button; a value that is not a boolean keeps it too (never a refused bar). */
    @Test fun moreButtonStaysUnlessThePageSaysFalse() {
        assertTrue(ChromeState.parse(shell(null)).moreButton)
        assertTrue(ChromeState.parse(shell(null).put("more", true)).moreButton)
        assertTrue(ChromeState.parse(shell(null).put("more", "no")).moreButton)
        assertFalse(ChromeState.parse(shell(null).put("more", false)).moreButton)
        // the right capsule is drawn only while something is in it; the shell fixture has two tabs
        assertTrue(ChromeState.parse(shell(null).put("more", false)).rightCapsule(rail = false))
        val bare = ChromeState.parse(shell(null).put("more", false).put("tabCount", 1))
        assertFalse(bare.rightCapsule(rail = false))
        assertTrue(ChromeState.parse(shell(null).put("more", false).put("tabCount", 1).put("search", "Search")).rightCapsule(rail = false))
        val withAccount = ChromeState.parse(shell(null).put("more", false).put("tabCount", 1).put("account", JSONObject("""{"label":"Me"}""")))
        assertTrue(withAccount.rightCapsule(rail = false))
        assertFalse(withAccount.rightCapsule(rail = true)) // the avatar stands in the rail there
    }

    /** `allDot`: the dot of the dock's "all" cell when no Space behind it shows one; a Space's own dot wins. */
    @Test fun allCellShowsAllDotUnlessASpaceBehindItIsMorePressing() {
        fun nine(extra: (Int) -> String) = (0 until 9).joinToString(",", "[", "]") { """{"id":"s$it","label":"S$it"${extra(it)}}""" }
        assertNull(ChromeState.parse(shell(nine { "" })).moreBadge)
        val dotted = ChromeState.parse(shell(nine { "" }).put("allDot", JSONObject().put("label", "1 to claim")))
        assertEquals(ChromeBadge(ChromeBadge.Kind.NOTICE, "1 to claim"), dotted.moreBadge)
        assertEquals("", ChromeState.parse(shell(nine { "" }).put("allDot", JSONObject())).allDot)
        assertNull(ChromeState.parse(shell(nine { "" }).put("allDot", true)).allDot)
        val pressing = ChromeState.parse(shell(nine { if (it == 7) ""","badge":{"kind":"attention","label":"waiting"}""" else "" }).put("allDot", JSONObject().put("label", "x")))
        assertEquals(ChromeBadge.Kind.ATTENTION, pressing.moreBadge!!.kind)
    }

    @Test fun warningColourFallsBackToDangerWhenThePageDoesNotSendOne() {
        val plain = ChromeState.parse(shell(null))
        assertEquals(plain.theme.danger, plain.theme.warning)
        val themed = ChromeState.parse(shell(null).put("theme", JSONObject(theme).put("warning", "#FF806000")))
        assertEquals(0xFF806000.toInt(), themed.theme.warning)
    }

    @Test fun rejectsDuplicateAndOversizedSpaceLists() {
        assertThrows(IllegalArgumentException::class.java) {
            ChromeState.parse(shell("""[{"id":"a","label":"A"},{"id":"a","label":"B"}]"""))
        }
        val many = (0..ChromeState.MAX_SPACES).joinToString(",", "[", "]") { """{"id":"s$it","label":"S"}""" }
        assertThrows(IllegalArgumentException::class.java) { ChromeState.parse(shell(many)) }
    }

    /** Floating capsules are the shell's: a page (settings) keeps the WebView between two strips. And the thin fill
     *  needs the page to blur behind it — "frosted" without "floating" would be a see-through bar over nothing. */
    @Test fun floatingIsTheShellsAndFrostedNeedsIt() {
        assertFalse(ChromeState.parse(shell(null)).floating)
        val floating = ChromeState.parse(shell(null).put("floating", true))
        assertTrue(floating.floating)
        assertFalse(floating.frosted)
        assertTrue(ChromeState.parse(shell(null).put("floating", true).put("frosted", true)).frosted)
        assertFalse(ChromeState.parse(shell(null).put("frosted", true)).frosted)
        val page = ChromeState.parse(JSONObject("""{"mode":"page","title":"Settings","back":"Back","theme":$theme,"floating":true,"frosted":true}"""))
        assertFalse(page.floating)
        assertFalse(page.frosted)
    }
}
