package com.forsion.tangu

import org.json.JSONObject

/**
 * State pushed by `mobile/src/nativeChrome.ts` (effective state of `lcl/engine/nativeChrome.ts` + live theme +
 * serialized icons). JSON only, size-capped, strictly validated; labels are translated by JS.
 */
internal data class ChromeIcons(
    val left: NativeIconSpec?, val right: NativeIconSpec?, val more: NativeIconSpec?, val back: NativeIconSpec?,
    val close: NativeIconSpec? = null,
    /** The dock's "all Spaces" cell, the right capsule's search button, the mark after a title that can be tapped. */
    val all: NativeIconSpec? = null, val search: NativeIconSpec? = null, val titleMore: NativeIconSpec? = null,
)

/**
 * Dot on a Space's icon: something in that Space wants a look. Same three kinds as the dots of the session list
 * (running / waiting for the user / unread); JS decides which one applies. `label` (translated by JS) is what a
 * screen reader announces — the dot itself says nothing.
 */
/**
 * NOTICE = not a Space's own state: something reached through the "all" cell wants a look ([ChromeState.allDot]), or — a
 * phone's fixed dock (Home · Chats · Notes · Apps · Me, 2026-11-19) — a launcher on the page behind the Apps / Me cell does
 * (sent as a cell's badge kind "notice"); drawn danger red, like the dot "More" carries.
 */
internal data class ChromeBadge(val kind: Kind, val label: String) { enum class Kind { RUNNING, ATTENTION, UNREAD, NOTICE } }

/**
 * One destination of the bottom navigation bar (a Space). Label translated by JS; icon serialized by JS.
 * `png` = the Space's own picture (a plugin Space's `iconFile`) as base64, downscaled by JS; blank = draw `icon`.
 * Vetted like the avatar's (see usablePng): an unusable one is dropped and the line icon is drawn instead.
 * `pinned` = the user keeps it in the dock (JS owns the choice); the others are reached through the "all" cell.
 */
internal data class ChromeSpace(
    val id: String, val label: String, val active: Boolean, val icon: NativeIconSpec?, val badge: ChromeBadge? = null,
    val png: String = "", val pinned: Boolean = false,
)

/**
 * Account avatar at the trailing end of the bar (first-level pages only; JS decides). `png` = the picture as
 * base64, already cropped square and downscaled by JS; blank = draw `icon` (initial / person glyph). An unusable
 * picture (not base64, not a PNG, oversized, a canvas larger than MAX_AVATAR_PX) is dropped by the parser: the
 * avatar is cosmetic, never a reason to refuse the bar — and never something to decode blindly.
 */
internal data class ChromeAccount(val label: String, val icon: NativeIconSpec?, val png: String)

internal data class ChromeState(
    val mode: Mode,
    val title: String,
    val left: Boolean,
    val right: Boolean,
    val tabCount: Int,
    val labels: Map<String, String>,
    val back: String,
    val theme: SheetTheme,
    val icons: ChromeIcons,
    /** Page mode: label of the optional trailing close (×) action; blank = no close button. */
    val close: String = "",
    /** Shell mode: Spaces for the bottom navigation bar; fewer than two = no bar. */
    val spaces: List<ChromeSpace> = emptyList(),
    val account: ChromeAccount? = null,
    /**
     * Shell mode: the page lays its content out under the bars (edge to edge) and wants them as capsules floating
     * over it. Absent / false = the bars keep their own strips and the WebView sits between them — pages and
     * covering overlays (settings, market, onboarding) always do: they know nothing about the capsules' room.
     */
    val floating: Boolean = false,
    /** With [floating]: the page blurs what is behind each capsule (it draws a plate where `layout` says), so the fill is thin. */
    val frosted: Boolean = false,
    /** Shell mode: name of the dock's last cell, the one that opens the list of all Spaces (the list itself is JS's to show). */
    val allLabel: String = "",
    /** Shell mode: label of a search button in the right capsule; blank = the page has nothing to search. */
    val search: String = "",
    /** Shell mode: a second, quieter part of the title (which vault, which account); with [titleTap] the title is a button. */
    val titleSub: String = "",
    val titleTap: Boolean = false,
    /**
     * Shell mode, a direct chat (2026-12-18, mock-up A): the contact's avatar before the title and [titleSub] stacked
     * under it (the contact's status) instead of behind a hairline. Cosmetic: an older page never sends them.
     */
    val titleAvatar: ChromeAccount? = null,
    val titleStack: Boolean = false,
    /** Shell mode: a short text button at the head of the right capsule ("Topics 3"); blank = none. Reports `chip`. */
    val chip: String = "",
    /** With [chip]: something behind it waits for the user (a small dot after the text, warning colour). */
    val chipDot: Boolean = false,
    /**
     * Shell mode: something behind "more" wants a look (an achievement to claim…): the button carries a dot. The text is
     * what a screen reader says (may be blank); null = no dot — and what an older page, which never sends it, gets.
     */
    val moreDot: String? = null,
    /**
     * Shell mode: false = no "more" button. On a phone "more" is the menu of the page on screen, and a page with nothing
     * of its own has none (JS decides). True is also what an older page, which never sends the field, gets.
     */
    val moreButton: Boolean = true,
    /**
     * Shell mode: an entry of the all-Spaces sheet wants a look (the app-wide launchers live there on a phone): the
     * dock's "all" cell carries a dot unless a Space behind it already shows a more pressing one. The text is what a
     * screen reader says (may be blank); null = no dot.
     */
    val allDot: String? = null,
    /**
     * Shell mode, wide layout: dp the page's docked left column takes from the WebView's left edge (0 = none). The left
     * capsule starts after it, so the column's own top is not under a capsule (2026-10-20, mock-up A2). Cosmetic: a
     * value that is not a sane number is 0.
     */
    val leftInset: Int = 0,
    /**
     * Shell mode: most dp the left capsule may take (0 = no limit) — the view on screen lays something out in the capsule
     * row right of it (wide windows: the board's menu button and tool island, mock-up A2). A longer title is cut.
     * Cosmetic like [leftInset].
     */
    val capLeftMax: Int = 0,
) {
    enum class Mode { SHELL, PAGE, HIDDEN }

    val visible get() = mode != Mode.HIDDEN
    /** The bottom bar belongs to the shell only: pages (settings, market) and covering overlays have none. */
    val spaceBar get() = mode == Mode.SHELL && spaces.size > 1

    /**
     * The dock's own cells (2026-10-09, variant ③ of the mock-up the user picked): every Space while they fit in
     * DOCK_CELLS, otherwise the pinned ones — the first ones when the page marked none — with the last cell left
     * for "all". List order, never the order of pinning: a Space keeps its place when another one is swapped.
     */
    val dock: List<ChromeSpace> by lazy {
        if (spaces.size <= DOCK_CELLS) spaces
        else spaces.filter { it.pinned }.ifEmpty { spaces }.take(DOCK_CELLS - 1)
    }
    /** The Spaces behind the "all" cell. */
    val more: List<ChromeSpace> by lazy { val shown = dock.map { it.id }.toSet(); spaces.filterNot { it.id in shown } }
    /** What the "all" cell shows: the most pressing dot of the Spaces behind it (see [pressing]), else [allDot] as a notice dot. */
    fun allBadge(behind: List<ChromeSpace>): ChromeBadge? = pressing(behind) ?: allDot?.let { ChromeBadge(ChromeBadge.Kind.NOTICE, it) }
    val moreBadge: ChromeBadge? by lazy { allBadge(more) }
    /** Shell mode: whether the right capsule has anything in it ([rail] = the avatar stands in the rail, not here). */
    fun rightCapsule(rail: Boolean): Boolean = chip.isNotBlank() || search.isNotBlank() || right || tabCount > 1 || moreButton || (!rail && account != null)

    /**
     * The rail's cells (wide windows) for [fit] places: every Space while they fit; past that the pinned ones (Home is
     * among them) and then the rest in list order, one place kept for "all". List order on screen either way.
     * Returns (cells, the Spaces behind "all"). Room for one place or none (a squat split-screen window): "all" alone.
     */
    fun railCells(fit: Int): Pair<List<ChromeSpace>, List<ChromeSpace>> {
        if (spaces.size <= fit) return spaces to emptyList()
        if (fit <= 1) return emptyList<ChromeSpace>() to spaces
        val ids = (spaces.filter { it.pinned } + spaces.filterNot { it.pinned }).take(fit - 1).map { it.id }.toSet()
        return spaces.partition { it.id in ids }
    }

    companion object {
        val ACTIONS = setOf("left", "right", "tabs", "more", "back", "close", "account", "search", "title", "spacesAll", "chip")
        /** How many cells the dock has room for; with more Spaces than that the last one is "all". */
        const val DOCK_CELLS = 5

        /** What an "all" cell shows for the Spaces behind it: the most pressing dot of any (waiting for the user > running > unread). */
        fun pressing(spaces: List<ChromeSpace>): ChromeBadge? =
            spaces.mapNotNull { it.badge }.minByOrNull { listOf(ChromeBadge.Kind.ATTENTION, ChromeBadge.Kind.RUNNING, ChromeBadge.Kind.UNREAD, ChromeBadge.Kind.NOTICE).indexOf(it.kind) }
        const val MAX_SPACES = 64 // = MAX_SPACES in mobile/src/nativeChrome.ts, which trims the list before sending
        const val MAX_AVATAR_CHARS = 131_072 // = MAX_AVATAR_CHARS in mobile/src/nativeChrome.ts (a 96px PNG stays far below)
        /** Largest picture side the bar decodes (JS sends 96px). A few KB of PNG can declare a canvas of gigabytes. */
        const val MAX_AVATAR_PX = 512
        private val BASE64 = Regex("^[A-Za-z0-9+/]+={0,2}$")
        private val PNG_SIGNATURE = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)

        /** [raw] when it is a base64 PNG whose declared size is 1..MAX_AVATAR_PX on both sides, else "". */
        internal fun usablePng(raw: String): String {
            if (raw.length < 32 || raw.length > MAX_AVATAR_CHARS || !BASE64.matches(raw)) return ""
            // Width and height live in the IHDR chunk, which is always first: bytes 16..23 = inside the first 32 characters.
            val head = try { java.util.Base64.getDecoder().decode(raw.substring(0, 32)) } catch (_: IllegalArgumentException) { return "" }
            if (head.size < 24 || !head.copyOfRange(0, 8).contentEquals(PNG_SIGNATURE)) return ""
            if (String(head, 12, 4, Charsets.US_ASCII) != "IHDR") return ""
            fun int(at: Int) = (0 until 4).fold(0L) { acc, i -> (acc shl 8) or (head[at + i].toLong() and 0xFF) }
            return if (int(16) in 1..MAX_AVATAR_PX && int(20) in 1..MAX_AVATAR_PX) raw else ""
        }

        private fun account(json: JSONObject, key: String = "account"): ChromeAccount? {
            val o = json.optJSONObject(key) ?: return null
            return ChromeAccount(
                NativeJson.str(o, "label", 128), o.optJSONObject("icon")?.let(NativeJson::icon),
                usablePng(o.opt("png") as? String ?: ""),
            )
        }

        /** Cosmetic, like the avatar: an unknown kind (a newer page) draws no dot instead of refusing the whole bar. */
        private fun badge(space: JSONObject): ChromeBadge? {
            val o = space.optJSONObject("badge") ?: return null
            val kind = when (o.opt("kind")) {
                "running" -> ChromeBadge.Kind.RUNNING
                "attention" -> ChromeBadge.Kind.ATTENTION
                "unread" -> ChromeBadge.Kind.UNREAD
                // a phone's fixed dock (2026-11-19): a launcher on the Apps / Me page wants a look — the same red dot as [allDot]
                "notice" -> ChromeBadge.Kind.NOTICE
                else -> return null
            }
            return ChromeBadge(kind, NativeJson.optStr(o, "label", 128))
        }

        /** Cosmetic, never a reason to refuse the bar: a label that is not a short string still draws the dot, only unannounced. */
        private fun dot(json: JSONObject, key: String): String? {
            val o = json.optJSONObject(key) ?: return null
            return (o.opt("label") as? String)?.takeIf { it.length <= 128 } ?: ""
        }

        /** A dp length that only moves the capsules: not a sane number → 0 (none), never a refused bar. */
        private fun dpField(json: JSONObject, key: String): Int =
            (json.opt(key) as? Number)?.toDouble()?.takeIf { it in 0.0..4000.0 }?.toInt() ?: 0

        private fun spaces(json: JSONObject): List<ChromeSpace> {
            val array = json.optJSONArray("spaces") ?: return emptyList()
            require(array.length() <= MAX_SPACES) { "Too many spaces" }
            return (0 until array.length()).map { i ->
                val o = array.getJSONObject(i)
                ChromeSpace(
                    NativeJson.str(o, "id", 128), NativeJson.str(o, "label", 128), NativeJson.optBool(o, "active"),
                    o.optJSONObject("icon")?.let(NativeJson::icon), badge(o), usablePng(o.opt("png") as? String ?: ""),
                    pinned = NativeJson.optBool(o, "pinned"),
                )
            }.also { list -> require(list.map { it.id }.toSet().size == list.size) { "Duplicate space id" } }
        }

        fun parse(json: JSONObject): ChromeState {
            require(json.toString().length <= 512_000) { "Chrome state too large" } // up to MAX_SPACES serialized icons
            val mode = when (NativeJson.str(json, "mode", 16)) {
                "shell" -> Mode.SHELL
                "page" -> Mode.PAGE
                "hidden" -> Mode.HIDDEN
                else -> throw IllegalArgumentException("Unknown chrome mode")
            }
            val theme = NativeJson.theme(json.getJSONObject("theme"))
            val iconsJson = json.optJSONObject("icons")
            fun icon(key: String) = iconsJson?.optJSONObject(key)?.let(NativeJson::icon)
            val icons = ChromeIcons(icon("left"), icon("right"), icon("more"), icon("back"), icon("close"), icon("all"), icon("search"), icon("titleMore"))
            return when (mode) {
                Mode.SHELL -> {
                    val labels = json.getJSONObject("labels")
                    val count = json.get("tabCount")
                    require(count is Number && count.toInt() in 0..9999) { "Invalid tabCount" }
                    ChromeState(
                        mode, NativeJson.str(json, "title", 512),
                        left = NativeJson.optBool(json, "left"), right = NativeJson.optBool(json, "right"),
                        tabCount = count.toInt(),
                        labels = listOf("left", "right", "tabs", "more").associateWith { NativeJson.str(labels, it, 128) },
                        back = "", theme = theme, icons = icons, spaces = spaces(json), account = account(json),
                        floating = NativeJson.optBool(json, "floating"),
                        frosted = NativeJson.optBool(json, "floating") && NativeJson.optBool(json, "frosted"),
                        allLabel = NativeJson.optStr(json, "allLabel", 128), search = NativeJson.optStr(json, "search", 128),
                        titleSub = NativeJson.optStr(json, "titleSub", 128), titleTap = NativeJson.optBool(json, "titleTap"),
                        // cosmetic like the account avatar: a malformed one draws no avatar instead of refusing the bar
                        titleAvatar = runCatching { account(json, "titleAvatar") }.getOrNull(), titleStack = NativeJson.optBool(json, "titleStack"),
                        chip = json.optJSONObject("chip")?.let { NativeJson.optStr(it, "label", 128) } ?: "",
                        chipDot = json.optJSONObject("chip")?.let { NativeJson.optBool(it, "dot") } ?: false,
                        moreDot = dot(json, "moreDot"),
                        // Only an explicit `false` takes the button away: anything else (absent, not a boolean) keeps it.
                        moreButton = json.opt("more") != false, allDot = dot(json, "allDot"),
                        leftInset = dpField(json, "leftInset"), capLeftMax = dpField(json, "capLeftMax"),
                    )
                }
                Mode.PAGE -> ChromeState(
                    mode, NativeJson.str(json, "title", 512), left = false, right = false, tabCount = 0,
                    labels = emptyMap(), back = NativeJson.str(json, "back", 128), theme = theme, icons = icons,
                    close = NativeJson.optStr(json, "close", 128),
                )
                Mode.HIDDEN -> ChromeState(mode, "", false, false, 0, emptyMap(), "", theme, icons)
            }
        }
    }
}
