package com.forsion.tangu

import java.net.URLDecoder
import java.net.URLEncoder

/** The bridge supplies only the channel and link. Card text comes from the anonymous public endpoint. */
class SocialCard private constructor(
    val channel: String,
    val url: String,
    val title: String,
    val description: String,
    val imageUrl: String,
) {
    class Request(val channel: String, val url: String) {
        val wechat = channel == "wechat" || channel == "timeline"
        private val origin: String
        private val base: String
        private val subpage: String?

        init {
            require(channel in setOf("wechat", "timeline", "qq", "qzone") && url.length <= 2048)
            val match = requireNotNull(page.matchEntire(url))
            origin = match.groupValues[1]
            base = "$origin/api/amadeus/public/shares/${match.groupValues[2]}"
            subpage = match.groups[3]?.value?.let { fragment ->
                // Match encodeURIComponent, including its five unescaped punctuation marks.
                val path = URLDecoder.decode(fragment, "UTF-8")
                val canonical = URLEncoder.encode(path, "UTF-8").replace("+", "%20")
                    .replace("%21", "!").replace("%27", "'").replace("%28", "(").replace("%29", ")").replace("%7E", "~")
                require(fragment == canonical && path.none { it.code < 32 || it.code == 127 })
                require(path.split('/').all { it.isNotEmpty() && !it.startsWith('.') })
                path
            }
        }

        // UnitHttp suppresses the process-wide WebView cookie jar, redirects and caches.
        internal fun load(language: String?, http: UnitHttp = UnitHttp.UrlConnection(2 * 1024 * 1024, 3000)): SocialCard {
            val headers = mapOf("Accept-Language" to if (language == "en") "en" else "zh", "Cache-Control" to "no-store")
            fun read(endpoint: String): org.json.JSONObject {
                check(!Thread.currentThread().isInterrupted)
                val response = http.send("GET", "$base/$endpoint", headers, null)
                check(response.status == 200)
                return checkNotNull(response.json())
            }
            if (subpage != null) {
                val pages = read("tree").getJSONArray("pages")
                check((0 until pages.length()).any { pages.opt(it) == subpage })
            }
            val data = read("card")
            val title = data.opt("title")
            val description = data.opt("description")
            check(title is String && title.isNotBlank() && title.length <= 128)
            check(description is String && description.length <= 240)
            return SocialCard(channel, url, title, description, "$origin/shared/forsion-share.png")
        }
    }

    companion object {
        private val page = Regex("""(https://ai2?\.forsion\.net)/(?:web/)?share/([A-Za-z0-9_-]{24})(?:#((?:[A-Za-z0-9_.!~*'()-]|%[A-Fa-f0-9]{2})++))?""")
    }
}
