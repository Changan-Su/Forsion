package com.forsion.tangu

import org.junit.Assert.*
import org.junit.Test

class SocialCardTest {
    private val origin = "https://ai.forsion.net"
    private val token = "abcdefghijklmnopqrstuv_-"
    private val url = "$origin/share/$token"
    private val card = """{"title":"Public","description":"Summary","url":"https://example.invalid","imageUrl":"https://example.invalid/x"}"""

    @Test
    fun anonymousReadOnOriginalHostIgnoresAlternateUrlsAndRequiresPublicSubpage() {
        for (host in listOf(origin, "https://ai2.forsion.net")) {
            for (base in listOf("", "/web")) {
                for (channel in listOf("wechat", "timeline", "qq", "qzone")) {
                    val link = "$host$base/share/$token#Book%2F%E6%B5%8B%E8%AF%95%20('1').md"
                    val request = SocialCard.Request(channel, link)
                    val calls = mutableListOf<String>()
                    val item = request.load("en") { method, endpoint, headers, body ->
                        calls.add(endpoint)
                        assertEquals("GET", method)
                        assertEquals(mapOf("Accept-Language" to "en", "Cache-Control" to "no-store"), headers)
                        assertNull(body)
                        UnitHttp.Resp(200, if (endpoint.endsWith("/card")) card else """{"pages":["Book/测试 ('1').md"]}""", 0)
                    }
                    val api = "$host/api/amadeus/public/shares/$token"
                    assertEquals(listOf("$api/tree", "$api/card"), calls)
                    assertEquals(link, item.url)
                    assertEquals("$host/shared/forsion-share.png", item.imageUrl)
                    assertEquals("Public", item.title)
                    assertEquals("Summary", item.description)
                    assertEquals(channel == "wechat" || channel == "timeline", request.wechat)
                }
            }
        }
    }

    @Test
    fun onlyPublicLinksAndVisibleCanonicalPaths() {
        listOf(
            "https://localhost/share/$token", "http://ai.forsion.net/share/$token",
            "$origin.bad.test/share/$token", "$origin@bad.test/share/$token", "$origin:443/share/$token",
            "$origin/invite/$token", "$origin/web/invite/$token", "$origin/share/../invite/$token",
            "$url?token=private", "$url#", "$url#bad%ZZ", "$url#raw/path", "$url#A%2F.hidden",
            "$url#%00note", "$url#%FF", "$url#%2f", "$url#%41", "$url#A%2F%2FB", "$url#A%2F",
            "$url#one?token=x", "$url#one#two", "$url/", url.dropLast(1), "$url#" + "a".repeat(2048),
        ).forEach { link -> assertThrows(link, IllegalArgumentException::class.java) { SocialCard.Request("wechat", link) } }
        assertThrows(IllegalArgumentException::class.java) { SocialCard.Request("other", url) }
    }

    @Test
    fun missingSubpagesRedirectsRevocationsAndInvalidCardsFailClosed() {
        assertThrows(IllegalStateException::class.java) {
            SocialCard.Request("qq", "$url#private.md").load("zh") { _, endpoint, _, _ ->
                assertTrue(endpoint.endsWith("/tree"))
                UnitHttp.Resp(200, """{"pages":["other.md"]}""", 0)
            }
        }
        for ((status, data) in listOf(302 to card, 410 to card, 200 to "null", 200 to """{"title":1}""", 200 to "{}")) {
            assertThrows(IllegalStateException::class.java) {
                SocialCard.Request("timeline", url).load("zh") { _, endpoint, _, _ ->
                    assertTrue(endpoint.endsWith("/card"))
                    UnitHttp.Resp(status, data, 0)
                }
            }
        }
    }

    @Test
    fun qqCallbacksMustMatchTheActiveChannelAndApplication() {
        val chat = QQShareRoute("12345678", false)
        val zone = QQShareRoute("12345678", true)
        val callback = "action=shareToQQ&result=cancel"
        assertTrue(chat.accepts("tencent12345678", callback))
        assertFalse(zone.accepts("tencent12345678", callback))
        assertTrue(zone.accepts("tencent12345678", "action=shareToQzone&result=complete"))
        assertFalse(chat.accepts("tencent999999", callback))
        assertFalse(chat.accepts("tencent12345678", callback + "&action=other"))
        assertFalse(chat.accepts("tencent12345678", "action=login&result=complete"))
        assertFalse(chat.accepts("tencent12345678", null))
    }
}
