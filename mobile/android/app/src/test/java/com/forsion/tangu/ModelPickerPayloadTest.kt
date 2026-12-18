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
    @Test fun showsHostNameForCurrentValueOutsideOptions() {
        val hash = "pr-" + "0123456789abcdef".repeat(2)
        fun field(value: String, valueLabel: String?) = fixture().also { json ->
            val f = json.getJSONArray("fields").getJSONObject(0).put("value", value)
            if (valueLabel != null) f.put("valueLabel", valueLabel)
        }.let { ModelPickerPayload.parse(it).fields.first() }
        // The host's display name wins over the raw id when the opening value is not listed
        assertEquals("Hidden model", field("custom/hidden", "Hidden model").labelFor("custom/hidden", "Retired"))
        // Listed options keep their own label; valueLabel only describes the opening value
        assertEquals("B", field("custom/hidden", "Hidden model").labelFor("b", "Retired"))
        // Older hosts send no valueLabel: an opaque route id reads as retired, never as the hash
        assertEquals("Retired", field(hash, null).labelFor(hash, "Retired"))
        assertEquals("Retired", field(hash.uppercase().replace("PR-", "pr-"), null).labelFor(hash.uppercase().replace("PR-", "pr-"), "Retired"))
        // A host label that is itself a hash is caught by the same guard
        assertEquals("Retired", field(hash, hash).labelFor(hash, "Retired"))
        // Ordinary custom ids stay as they are
        assertEquals("custom/my-model", field("custom/my-model", null).labelFor("custom/my-model", "Retired"))
        assertEquals("pr-short", field("pr-short", null).labelFor("pr-short", "Retired"))
    }
    @Test fun parsesOptionalRetiredLabelAndRejectsOversizedValueLabel() {
        assertNull(ModelPickerPayload.parse(fixture()).labels["retired"])
        val json = fixture()
        json.getJSONObject("labels").put("retired", "已下架的模型")
        assertEquals("已下架的模型", ModelPickerPayload.parse(json).labels["retired"])
        json.getJSONArray("fields").getJSONObject(0).put("valueLabel", "x".repeat(257))
        assertThrows(IllegalArgumentException::class.java) { ModelPickerPayload.parse(json) }
        json.getJSONArray("fields").getJSONObject(0).put("valueLabel", 42)
        assertThrows(IllegalArgumentException::class.java) { ModelPickerPayload.parse(json) }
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
