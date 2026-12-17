package com.forsion.tangu

import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ModelPickerPayloadTest {
    private fun fixture() = JSONObject("""{
      "requestId":"test-1","title":"Models","labels":{"done":"Done","search":"Search","empty":"Empty","back":"Back","advanced":"Advanced"},
      "theme":{"dark":false,"accent":"#4d8794"},
      "fields":[{"id":"model","label":"Model","value":"a","groups":[{"label":"Provider","options":[{"value":"a","label":"A"},{"value":"b","label":"B"}]}]}]
    }""")
    @Test fun acceptsLegacyAndFullPalette() {
        assertNull(ModelPickerPayload.parse(fixture()).palette)
        val theme = JSONObject("""{"dark":false,"background":"#FFF8F7F6","surface":"#FFFFFFFF","text":"#FF202124",
            "muted":"#FF6E7076","border":"#1A000000","accent":"#FFFFFFFF","accentInk":"#FF466A50",
            "onAccent":"#FF000000","danger":"#FFD04040"}""")
        val parsed = ModelPickerPayload.parse(fixture().put("theme", theme)).palette!!
        assertEquals(0xFF466A50.toInt(), parsed.accentInk)
        assertEquals(0xFFF8F7F6.toInt(), parsed.background)
    }

    @Test fun validatesSelectionsAgainstCallerCatalog() {
        val p = ModelPickerPayload.parse(fixture())
        assertEquals(mapOf("model" to "a"), p.initialValues())
        assertTrue(p.validValues(mapOf("model" to "b")))
        assertFalse(p.validValues(mapOf("model" to "c")))
        assertFalse(p.validValues(mapOf("model" to "b", "injected" to "x")))
        assertFalse(p.validValues(emptyMap()))
    }
    @Test fun preservesUnavailableCurrentModel() {
        val json = fixture()
        json.getJSONArray("fields").getJSONObject(0).put("value", "retired")
        val p = ModelPickerPayload.parse(json)
        assertTrue(p.validValues(mapOf("model" to "retired")))
    }
    @Test fun checksEffortAgainstTheChosenModel() {
        val json = fixture()
        val fields = json.getJSONArray("fields")
        val options = fields.getJSONObject(0).getJSONArray("groups").getJSONObject(0).getJSONArray("options")
        options.getJSONObject(0).put("thinkingIndex", 0)
        options.getJSONObject(1).put("thinkingIndex", 1)
        fun level(id: String) = JSONObject("""{"id":"thinking","label":"Effort","value":"$id","groups":[{"label":"","options":[{"value":"$id","label":"$id"}]}]}""")
        fields.put(level("low").put("value","minimal"))
        json.put("thinkingVariants", org.json.JSONArray().put(level("low")).put(level("off")))
        val p = ModelPickerPayload.parse(json)
        assertEquals("low", p.thinkingFor("a")?.value)
        assertEquals("off", p.thinkingFor("b")?.value)
        assertTrue(p.validValues(mapOf("model" to "b", "thinking" to "minimal")))
        assertTrue(p.validValues(mapOf("model" to "b", "thinking" to "off")))
        assertFalse(p.validValues(mapOf("model" to "b", "thinking" to "low")))
        val pending = mapOf("model" to "b", "thinking" to "off")
        assertEquals("minimal", p.compatibleValues(pending + ("model" to "a"))["thinking"])
        assertEquals("off", p.compatibleValues(pending)["thinking"])
        options.getJSONObject(1).put("thinkingIndex", 2)
        assertThrows(IllegalArgumentException::class.java) { ModelPickerPayload.parse(json) }
    }
    @Test fun rejectsDuplicateFieldAndOptionIds() {
        val fields = fixture()
        val array = fields.getJSONArray("fields")
        array.put(array.getJSONObject(0))
        assertThrows(IllegalArgumentException::class.java) { ModelPickerPayload.parse(fields) }
        val options = fixture()
        val choices = options.getJSONArray("fields").getJSONObject(0).getJSONArray("groups").getJSONObject(0).getJSONArray("options")
        choices.put(choices.getJSONObject(0))
        assertThrows(IllegalArgumentException::class.java) { ModelPickerPayload.parse(options) }
    }
    @Test fun rejectsExecutableOrOversizedValues() {
        val invalid = fixture().put("requestId", JSONObject())
        assertThrows(IllegalArgumentException::class.java) { ModelPickerPayload.parse(invalid) }
        assertThrows(IllegalArgumentException::class.java) { ModelPickerPayload.parse(fixture().put("title", "a".repeat(513000))) }
    }
}
