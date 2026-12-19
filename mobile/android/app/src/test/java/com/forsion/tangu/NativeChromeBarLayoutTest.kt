package com.forsion.tangu

import android.app.Application
import android.content.ComponentName
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.assertContentDescriptionEquals
import androidx.compose.ui.test.assertHeightIsEqualTo
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.assertTextEquals
import androidx.compose.ui.test.assertTouchHeightIsEqualTo
import androidx.compose.ui.test.assertWidthIsEqualTo
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.unit.width
import androidx.core.graphics.Insets
import androidx.test.core.app.ApplicationProvider
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The native bars by themselves — the two capsules at the top and the dock — laid out on the JVM (Robolectric): sizes,
 * what a screen reader is told, which Spaces the dock holds. No emulator; a few seconds. From mobile/: `npm run test:nativebar`.
 *
 * The emulator suite (scripts/native-shell-emu.cjs) is about the bars and the page fitting together; change
 * NativeChromeBar.kt and this is the first thing to run. Seen to fail with the code under test broken (2026-10-09):
 * the dock taking every pinned Space instead of four, "all" never being the selected cell, its dot taken from the
 * first Space behind it instead of the most pressing one.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w1000dp-h800dp-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NativeChromeBarLayoutTest {
    /** createComposeRule opens a ComponentActivity; the app's manifest does not list one (and a debug build should not get one for this). */
    @get:Rule(order = 0) val activity = object : ExternalResource() {
        override fun before() {
            val app = ApplicationProvider.getApplicationContext<Application>()
            shadowOf(app.packageManager).addActivityIfNotPresent(ComponentName(app.packageName, ComponentActivity::class.java.name))
        }
    }
    @get:Rule(order = 1) val compose = createComposeRule()

    private val theme = """{"dark":false,"background":"#FFF8F7F6","surface":"#FFFFFFFF","text":"#FF202124","muted":"#FF6E7076","border":"#1A000000","accent":"#FF4D8794","onAccent":"#FFFFFFFF","danger":"#FFD04040"}"""
    private val icon = """{"kind":"vector","viewBox":[0,0,24,24],"strokeWidth":2,"paths":[{"d":"M18 6 6 18","fill":false,"stroke":true}]}"""
    private fun shell(tabCount: Int = 2, spaces: String = "[]", extra: String = "") = ChromeState.parse(JSONObject("""{
      "mode":"shell","title":"Chat","left":true,"right":true,"tabCount":$tabCount,"floating":true,"frosted":true,
      "labels":{"left":"Left","right":"Right","tabs":"Tabs","more":"More"},"theme":$theme,"spaces":$spaces,
      "allLabel":"All","icons":{"all":$icon,"search":$icon,"titleMore":$icon}$extra
    }"""))
    /** [count] Spaces s0…, [active] the one you are in; [pinned] = the ones the user keeps in the dock, [badges] = id → kind. */
    private fun spaces(count: Int, active: Int, pinned: Set<Int> = emptySet(), badges: Map<Int, String> = emptyMap()) =
        (0 until count).joinToString(",", "[", "]") {
            val badge = badges[it]?.let { kind -> ""","badge":{"kind":"$kind","label":"$kind!"}""" } ?: ""
            """{"id":"s$it","label":"Space $it","active":${it == active},"pinned":${it in pinned}$badge}"""
        }

    private fun top(state: ChromeState, onAction: (String) -> Unit = {}) = compose.setContent {
        Box(Modifier.width(400.dp).height(NATIVE_CHROME_HEIGHT)) { NativeChromeBar(state, Insets.NONE, { _, _ -> }, onAction) }
    }

    @Test fun capsulesAndTheirButtonsHaveTheirSizes() {
        top(shell())
        compose.onNodeWithTag("nativeChrome.capLeft").assertHeightIsEqualTo(46.dp)
        compose.onNodeWithTag("nativeChrome.capRight").assertHeightIsEqualTo(46.dp)
        // a 40dp disc in the capsule, a 48dp target for the finger
        for (id in listOf("left", "right", "tabs", "more")) {
            compose.onNodeWithTag("nativeChrome.$id").assertWidthIsEqualTo(40.dp).assertHeightIsEqualTo(40.dp).assertTouchHeightIsEqualTo(48.dp)
        }
    }

    @Test fun topBarTellsAScreenReaderWhatEachButtonIs() {
        top(shell())
        compose.onNodeWithTag("nativeChrome.left").assertContentDescriptionEquals("Left")
        compose.onNodeWithTag("nativeChrome.right").assertContentDescriptionEquals("Right")
        compose.onNodeWithTag("nativeChrome.more").assertContentDescriptionEquals("More")
        compose.onNodeWithTag("nativeChrome.tabs").assertContentDescriptionEquals("Tabs").assertTextEquals("2") // "Tabs, 2"
        compose.onNodeWithTag("nativeChrome.title").assertTextEquals("Chat")
    }

    /** RibbonItem.dot behind "more" (an achievement to claim): a dot on the glyph's top-right, and the reason told to a screen reader. */
    @Test fun moreCarriesADotOnlyWhenThePageSaysSo() {
        var state by mutableStateOf(shell())
        compose.setContent { Box(Modifier.width(400.dp).height(NATIVE_CHROME_HEIGHT)) { NativeChromeBar(state, Insets.NONE, { _, _ -> }, {}) } }
        compose.onNodeWithTag("nativeChrome.moreDot", useUnmergedTree = true).assertDoesNotExist()
        fun said() = compose.onNodeWithTag("nativeChrome.more").fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription)
        assertEquals(null, said())
        state = shell(extra = ""","moreDot":{"label":"1 to claim"}""")
        val more = compose.onNodeWithTag("nativeChrome.more").getUnclippedBoundsInRoot()
        val dot = compose.onNodeWithTag("nativeChrome.moreDot", useUnmergedTree = true).assertWidthIsEqualTo(10.dp).getUnclippedBoundsInRoot()
        assertEquals(listOf(more.right - 17.dp, more.top + 7.dp), listOf(dot.left, dot.top)) // centred on the 22dp glyph's corner
        compose.onNodeWithTag("nativeChrome.more").assertContentDescriptionEquals("More")
        assertEquals("1 to claim", said())
    }

    /** A phone page with nothing of its own sends `more: false`: no button; and a right capsule with nothing left in it is not drawn. */
    @Test fun noMoreButtonWhenThePageHasNothingOfItsOwn() {
        var state by mutableStateOf(shell(extra = ""","more":false"""))
        compose.setContent { Box(Modifier.width(400.dp).height(NATIVE_CHROME_HEIGHT)) { NativeChromeBar(state, Insets.NONE, { _, _ -> }, {}) } }
        compose.onNodeWithTag("nativeChrome.more").assertDoesNotExist()
        compose.onNodeWithTag("nativeChrome.right").assertExists() // the fixture has a right panel and two tabs: the capsule stays
        compose.onNodeWithTag("nativeChrome.capRight").assertExists()
        state = ChromeState.parse(JSONObject("""{
          "mode":"shell","title":"Chat","left":true,"right":false,"tabCount":1,"floating":true,"more":false,
          "labels":{"left":"Left","right":"Right","tabs":"Tabs","more":"More"},"theme":$theme
        }"""))
        compose.onNodeWithTag("nativeChrome.capRight").assertDoesNotExist()
        compose.onNodeWithTag("nativeChrome.capLeft").assertExists()
    }

    @Test fun oneTabNeedsNoCountButton() {
        top(shell(tabCount = 1))
        compose.onNodeWithTag("nativeChrome.tabs").assertDoesNotExist()
        compose.onNodeWithTag("nativeChrome.more").assertExists()
    }

    @Test fun searchButtonAndTheTitlesSecondPartAreThereOnlyWhenThePageAsks() {
        top(shell())
        compose.onNodeWithTag("nativeChrome.search").assertDoesNotExist()
        compose.onNodeWithTag("nativeChrome.titleSub").assertDoesNotExist()
    }

    @Test fun pageWithSomethingToSearchGetsASearchButtonAndATitleThatIsAButton() {
        val asked = mutableListOf<String>()
        top(shell(extra = ""","search":"Search notes","titleSub":"Cloud vault","titleTap":true""")) { asked += it }
        compose.onNodeWithTag("nativeChrome.search").assertContentDescriptionEquals("Search notes")
            .assertWidthIsEqualTo(40.dp).assertTouchHeightIsEqualTo(48.dp).performClick()
        // one button for a screen reader ("Chat, Cloud vault"); the two parts are still there to be looked up
        compose.onNodeWithTag("nativeChrome.titleButton").assertTextEquals("Chat", "Cloud vault").assertHeightIsEqualTo(40.dp).assertTouchHeightIsEqualTo(48.dp).performClick()
        compose.onNodeWithTag("nativeChrome.titleSub", useUnmergedTree = true).assertTextEquals("Cloud vault")
        assertEquals(listOf("search", "title"), asked)
    }

    /** A direct chat (2026-12-18, mock-up A): avatar + name with the status under it (a tap = profile), "Topics 3" in the right capsule. */
    @Test fun directChatShowsTheContactAndATopicsButton() {
        val asked = mutableListOf<String>()
        top(shell(extra = ""","titleSub":"Online","titleTap":true,"titleStack":true,"titleAvatar":{"label":"Profile","icon":{"kind":"text","text":"X"}},"chip":{"label":"Topics 3","dot":true}""")) { asked += it }
        compose.onNodeWithTag("nativeChrome.titleAvatar").assertContentDescriptionEquals("Profile").performClick()
        val title = compose.onNodeWithTag("nativeChrome.title", useUnmergedTree = true).getUnclippedBoundsInRoot()
        val sub = compose.onNodeWithTag("nativeChrome.titleSub", useUnmergedTree = true).getUnclippedBoundsInRoot()
        assertTrue("status under the name", sub.top >= title.bottom - 1.dp)
        compose.onNodeWithTag("nativeChrome.chipDot", useUnmergedTree = true).assertExists()
        compose.onNodeWithTag("nativeChrome.chip").assertContentDescriptionEquals("Topics 3").assertTouchHeightIsEqualTo(48.dp).performClick()
        compose.onNodeWithTag("nativeChrome.titleButton").performClick()
        assertEquals(listOf("title", "chip", "title"), asked)
    }

    private fun dock(width: Int, state: () -> ChromeState, asked: MutableList<String> = mutableListOf()) = compose.setContent {
        Box(Modifier.width(width.dp).height(NATIVE_SPACE_BAR_HEIGHT)) {
            NativeSpaceBar(state(), Insets.NONE, { _, _ -> }, onAll = { asked += "all" }) { id, _ -> asked += id }
        }
    }
    private fun dock(width: Int, state: ChromeState, asked: MutableList<String> = mutableListOf()) = dock(width, { state }, asked)
    /** Whole dp on this screen (mdpi): a fifth of the dock rounds to a pixel either way. */
    private val pixel = 1f
    private fun left(tag: String) = compose.onNodeWithTag(tag).getUnclippedBoundsInRoot().left
    private fun widthOf(tag: String) = compose.onNodeWithTag(tag).getUnclippedBoundsInRoot().width

    @Test fun cellIsAnIconOverItsNameAndTheOneYouAreInIsSelected() {
        dock(400, shell(spaces = spaces(3, 1)))
        compose.onNodeWithTag("nativeChrome.dock").assertHeightIsEqualTo(68.dp)
        // few Spaces: cells at their widest, the dock as wide as they are (not the screen's width)
        compose.onNodeWithTag("nativeChrome.dock").assertWidthIsEqualTo(84.dp * 3 + 12.dp)
        for (i in 0..2) compose.onNodeWithTag("nativeChrome.space.s$i").assertWidthIsEqualTo(84.dp).assertHeightIsEqualTo(56.dp).assertTextEquals("Space $i")
        compose.onNodeWithTag("nativeChrome.space.s0").assertIsNotSelected()
        compose.onNodeWithTag("nativeChrome.space.s1").assertIsSelected()
        compose.onNodeWithTag("nativeChrome.spacesAll").assertDoesNotExist() // everything is in the dock already
    }

    @Test fun fiveSpacesFillTheDockAndNeedNoAllCell() {
        dock(400, shell(spaces = spaces(5, 0)))
        for (i in 0..4) compose.onNodeWithTag("nativeChrome.space.s$i").assertExists()
        compose.onNodeWithTag("nativeChrome.spacesAll").assertDoesNotExist()
        assertEquals("five equal cells in what the dock has inside its 12dp margins and 6dp padding", (400f - 24f - 12f) / 5f, widthOf("nativeChrome.space.s4").value, pixel)
    }

    @Test fun withMoreSpacesThanCellsTheDockHoldsThePinnedFourAndAnAllCell() {
        val asked = mutableListOf<String>()
        // six pinned: the dock still has four cells for Spaces — the first four in list order
        dock(400, shell(spaces = spaces(9, 4, pinned = setOf(0, 1, 4, 6, 7, 8))), asked)
        for (i in listOf(0, 1, 4, 6)) compose.onNodeWithTag("nativeChrome.space.s$i").assertExists()
        for (i in listOf(2, 3, 5, 7, 8)) compose.onNodeWithTag("nativeChrome.space.s$i").assertDoesNotExist()
        compose.onNodeWithTag("nativeChrome.spacesAll").assertTextEquals("All").assertIsNotSelected().assertHeightIsEqualTo(56.dp)
        compose.onNodeWithTag("nativeChrome.space.s4").assertIsSelected()
        val w = (400f - 24f - 12f) / 5f
        assertEquals(w, widthOf("nativeChrome.space.s0").value, pixel)
        assertEquals(w, widthOf("nativeChrome.spacesAll").value, pixel)
        assertEquals("cells stand in list order, 'all' last", 12f + 6f + 4 * w, left("nativeChrome.spacesAll").value, 2 * pixel)
        compose.onNodeWithTag("nativeChrome.spacesAll").assertTouchHeightIsEqualTo(56.dp)
        compose.onNodeWithTag("nativeChrome.space.s6").performClick()
        compose.onNodeWithTag("nativeChrome.spacesAll").performClick()
        assertEquals(listOf("s6", "all"), asked)
    }

    @Test fun inASpaceThatIsNotInTheDockTheAllCellIsTheSelectedOne() {
        dock(400, shell(spaces = spaces(9, 7, pinned = setOf(0, 1, 2, 3))))
        compose.onNodeWithTag("nativeChrome.spacesAll").assertIsSelected()
        for (i in 0..3) compose.onNodeWithTag("nativeChrome.space.s$i").assertIsNotSelected()
    }

    @Test fun cellsStayWhereTheyAreWhateverSpaceYouAreIn() {
        var active by mutableStateOf(0)
        dock(360, { shell(spaces = spaces(9, active, pinned = setOf(0, 1, 2, 3))) })
        fun places() = (0..3).map { left("nativeChrome.space.s$it") } + left("nativeChrome.spacesAll")
        val before = places()
        for (next in listOf(2, 8)) { // another cell of the dock, then a Space behind "all"
            active = next
            compose.waitForIdle()
            assertEquals("in Space $next", before, places())
        }
    }

    @Test fun allCellCarriesTheMostPressingDotOfTheSpacesBehindIt() {
        // s1 is in the dock with its own dot; behind "all": s5 unread, s7 waiting for the user, s8 running
        dock(400, shell(spaces = spaces(9, 0, pinned = setOf(0, 1, 2, 3), badges = mapOf(1 to "running", 5 to "unread", 7 to "attention", 8 to "running"))))
        fun state(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().config.getOrNull(SemanticsProperties.StateDescription)
        assertEquals("running!", state("nativeChrome.space.s1"))
        assertEquals("attention!", state("nativeChrome.spacesAll"))
        assertEquals(null, state("nativeChrome.space.s2"))
    }

    // ── the rail (wide windows, 2026-10-20 mock-up A2) ──

    private val account = ""","account":{"label":"Me","icon":{"kind":"text","text":"M"},"png":""}"""
    private fun rail(height: Int, state: ChromeState, asked: MutableList<String> = mutableListOf()) = compose.setContent {
        Box(Modifier.width(NATIVE_RAIL_WIDTH).height(height.dp)) {
            NativeSpaceRail(state, Insets.NONE, onAll = { asked += "all" }, onAccount = { asked += "account" }) { id, _ -> asked += id }
        }
    }

    @Test fun railHoldsEverySpaceItsHeightHasRoomForAndTheAvatarAtItsFoot() {
        val asked = mutableListOf<String>()
        // 800dp: 8 top + 10 bottom + a 40dp avatar leave 742dp = twelve 58dp cells with 4dp between them
        rail(800, shell(spaces = spaces(9, 3), extra = account), asked)
        for (i in 0..8) compose.onNodeWithTag("nativeChrome.space.s$i").assertWidthIsEqualTo(62.dp).assertHeightIsEqualTo(58.dp)
        compose.onNodeWithTag("nativeChrome.spacesAll").assertDoesNotExist()
        compose.onNodeWithTag("nativeChrome.space.s3").assertIsSelected()
        val avatar = compose.onNodeWithTag("nativeChrome.account").getUnclippedBoundsInRoot()
        assertEquals("the avatar sits at the rail's foot", 800f - 10f, avatar.bottom.value, pixel)
        compose.onNodeWithTag("nativeChrome.space.s5").performClick()
        compose.onNodeWithTag("nativeChrome.account").performClick()
        assertEquals(listOf("s5", "account"), asked)
    }

    @Test fun shortRailHoldsThePinnedOnesFirstAndAnAllCell() {
        // 360dp (a phone on its side): 360 − 18 − 40 = 302dp → four 58dp places (five would need 306): three Spaces and "all";
        // the pinned ones first (s0, s6), then the rest in list order (s1) — on screen in list order
        rail(360, shell(spaces = spaces(9, 7, pinned = setOf(0, 6)), extra = account))
        for (i in listOf(0, 1, 6)) compose.onNodeWithTag("nativeChrome.space.s$i").assertExists()
        for (i in listOf(2, 3, 4, 5, 7, 8)) compose.onNodeWithTag("nativeChrome.space.s$i").assertDoesNotExist()
        compose.onNodeWithTag("nativeChrome.spacesAll").assertIsSelected() // you are in s7, behind "all"
        assertEquals(listOf("s0", "s1", "s6"), shell(spaces = spaces(9, 7, pinned = setOf(0, 6))).railCells(4).first.map { it.id })
        assertEquals(emptyList<String>(), shell(spaces = spaces(9, 7, pinned = setOf(0, 6))).railCells(1).first.map { it.id })
    }

    @Test fun withTheRailTheCapsulesStartAfterItAndTheDockedColumnAndTheAvatarLeavesTheRightOne() {
        val state = shell(extra = """$account,"leftInset":320""")
        compose.setContent { Box(Modifier.width(1200.dp).height(NATIVE_CHROME_HEIGHT)) { NativeChromeBar(state, Insets.NONE, { _, _ -> }, {}, rail = true) } }
        assertEquals(76f + 320f + 12f, left("nativeChrome.capLeft").value, pixel)
        compose.onNodeWithTag("nativeChrome.account").assertDoesNotExist()
    }

    @Test fun withoutTheRailTheAvatarStaysInTheRightCapsule() {
        top(ChromeState.parse(JSONObject("""{"mode":"shell","title":"Chat","left":false,"right":false,"tabCount":1,"labels":{"left":"L","right":"R","tabs":"T","more":"M"},"theme":$theme$account}""")))
        compose.onNodeWithTag("nativeChrome.account").assertExists()
        assertEquals(12f, left("nativeChrome.capLeft").value, pixel)
    }

    @Test fun capLeftMaxCutsALongTitleAndLeavesAShortOneAsItIs() {
        // the board on a wide window: the page caps the left capsule so its menu button and tool island keep their row
        val long = "A board title far too long for the room left beside the board's menu button and tool island"
        var state by mutableStateOf(shell(extra = ""","leftInset":320,"capLeftMax":200""").copy(title = long))
        compose.setContent { Box(Modifier.width(1200.dp).height(NATIVE_CHROME_HEIGHT)) { NativeChromeBar(state, Insets.NONE, { _, _ -> }, {}, rail = true) } }
        assertEquals(200f, widthOf("nativeChrome.capLeft").value, pixel)
        compose.onNodeWithTag("nativeChrome.title").assertExists()
        state = state.copy(title = "Chat")
        compose.waitForIdle()
        assertTrue("a short title keeps its own width", widthOf("nativeChrome.capLeft").value < 150f)
        assertEquals("not a sane number: no cap", 0, shell(extra = ""","capLeftMax":-5""").capLeftMax)
    }

    // ---- the droplet: touches. The motion itself is DockDropletTest; a frame of it is a screenshot on the emulator. ----

    /** A finger along the dock over these cells, left down: while it is the dock runs frames, so the clock is ours. */
    private fun slide(vararg tags: String) {
        compose.mainClock.autoAdvance = false
        val dock = compose.onNodeWithTag("nativeChrome.dock").getUnclippedBoundsInRoot()
        val y = (dock.bottom - dock.top).value / 2
        val xs = tags.map { tag -> compose.onNodeWithTag(tag).getUnclippedBoundsInRoot().let { (it.left + it.right).value / 2 - dock.left.value } }
        compose.onNodeWithTag("nativeChrome.dock").performTouchInput {
            down(Offset(xs[0], y))
            for ((a, b) in xs.zipWithNext()) for (i in 1..8) moveTo(Offset(a + (b - a) * i / 8, y))
        }
        compose.mainClock.advanceTimeBy(64)
    }
    private fun lift(cancel: Boolean = false) {
        compose.onNodeWithTag("nativeChrome.dock").performTouchInput { if (cancel) cancel() else up() }
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
    }
    private fun selected(tag: String) = compose.onNodeWithTag(tag).fetchSemanticsNode().config.getOrNull(SemanticsProperties.Selected) == true

    @Test fun aTapSelectsAtOnceWithoutWaitingForThePage() {
        val asked = mutableListOf<String>()
        dock(400, shell(spaces = spaces(4, 1)), asked)
        compose.onNodeWithTag("nativeChrome.space.s3").performClick()
        compose.onNodeWithTag("nativeChrome.space.s3").assertIsSelected()
        compose.onNodeWithTag("nativeChrome.space.s1").assertIsNotSelected()
        assertEquals(listOf("s3"), asked)
    }

    @Test fun aTapThePageNeverConfirmsGoesBack() {
        dock(400, shell(spaces = spaces(4, 1)))
        compose.onNodeWithTag("nativeChrome.space.s3").performClick()
        compose.waitUntil(DOCK_PENDING_MS + 3000) { selected("nativeChrome.space.s1") }
    }

    @Test fun slidingAlongTheDockPicksOnReleaseAndOnlyThen() {
        val asked = mutableListOf<String>()
        dock(400, shell(spaces = spaces(4, 0)), asked)
        slide("nativeChrome.space.s0", "nativeChrome.space.s2")
        assertEquals("a finger still down has not chosen yet", emptyList<String>(), asked)
        compose.onNodeWithTag("nativeChrome.space.s2").assertIsSelected() // the cell under it lights up all the same
        lift()
        assertEquals("one switch, and no tap on the way", listOf("s2"), asked)
        compose.onNodeWithTag("nativeChrome.space.s2").assertIsSelected()
    }

    @Test fun thePageAnsweringMidSlideDoesNotDropTheFinger() {
        var state by mutableStateOf(shell(spaces = spaces(4, 0)))
        val asked = mutableListOf<String>()
        dock(400, { state }, asked)
        compose.onNodeWithTag("nativeChrome.space.s1").performClick() // the page has not answered yet
        slide("nativeChrome.space.s1", "nativeChrome.space.s3")
        compose.runOnUiThread { state = shell(spaces = spaces(4, 1)); Snapshot.sendApplyNotifications() }
        compose.mainClock.advanceTimeBy(64)
        lift()
        assertEquals(listOf("s1", "s3"), asked)
    }

    @Test fun slidingBackToWhereItStartedSwitchesNothing() {
        val asked = mutableListOf<String>()
        dock(400, shell(spaces = spaces(4, 1)), asked)
        slide("nativeChrome.space.s1", "nativeChrome.space.s3", "nativeChrome.space.s1")
        lift()
        assertEquals(emptyList<String>(), asked)
    }

    @Test fun aSlideTheSystemTakesAwayPicksNothing() {
        val asked = mutableListOf<String>()
        dock(400, shell(spaces = spaces(4, 0)), asked)
        slide("nativeChrome.space.s0", "nativeChrome.space.s3")
        lift(cancel = true)
        assertEquals(emptyList<String>(), asked)
        compose.onNodeWithTag("nativeChrome.space.s0").assertIsSelected()
    }

    @Test fun slidingToAllOpensItAndLeavesTheSelectionAlone() {
        val asked = mutableListOf<String>()
        dock(400, shell(spaces = spaces(9, 1, pinned = setOf(0, 1, 2, 3))), asked)
        slide("nativeChrome.space.s1", "nativeChrome.spacesAll")
        lift()
        assertEquals(listOf("all"), asked)
        compose.onNodeWithTag("nativeChrome.space.s1").assertIsSelected()
    }

    @Test fun aFingerGoingUpTheDockIsNotASlide() {
        val asked = mutableListOf<String>()
        dock(400, shell(spaces = spaces(4, 0)), asked)
        compose.onNodeWithTag("nativeChrome.dock").performTouchInput {
            val c = center
            down(c)
            for (i in 1..6) moveTo(Offset(c.x + i, c.y - i * 12))
            up()
        }
        compose.waitForIdle()
        compose.onNodeWithTag("nativeChrome.space.s0").assertIsSelected()
        assertTrue("no switch: $asked", asked.none { it == "s0" || it == "s2" || it == "s3" })
    }

    @Test fun aLeavingDockStaysOnScreenWithoutTakingTouchesAndThenGoes() {
        var wanted by mutableStateOf(shell(spaces = spaces(4, 0)))
        var settled by mutableIntStateOf(0)
        val asked = mutableListOf<String>()
        compose.setContent {
            Box(Modifier.width(400.dp).height(NATIVE_SPACE_BAR_HEIGHT)) {
                NativeDockHost(wanted, Insets.NONE, { _, _ -> }, onAll = {}, onSpace = { id, _ -> asked += id }, animated = { true }, onSettled = { settled++ })
            }
        }
        compose.waitForIdle()
        val before = settled
        compose.mainClock.autoAdvance = false
        compose.runOnUiThread { wanted = wanted.copy(spaces = emptyList()); Snapshot.sendApplyNotifications() }
        compose.mainClock.advanceTimeBy(100)
        assertEquals("it does not vanish with the page's state", before, settled)
        compose.onNodeWithTag("nativeChrome.dock").assertDoesNotExist() // what a screen reader or a test can reach: nothing
        compose.mainClock.advanceTimeBy(600)
        compose.mainClock.autoAdvance = true
        compose.waitForIdle()
        assertEquals(before + 1, settled)
        assertEquals(emptyList<String>(), asked)
    }
}
