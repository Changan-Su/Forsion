package com.forsion.tangu

import org.json.JSONObject

/** JSON-only boundary: no executable callbacks, credentials or URLs cross the picker bridge. */
internal data class PickerChoice(val value: String, val label: String, val detail: String, val badge: String, val thinkingIndex: Int? = null)
internal data class PickerSection(val label: String, val options: List<PickerChoice>)
internal data class PickerField(val id: String, val label: String, val value: String, val groups: List<PickerSection>, val valueLabel: String = "") {
    /** Option label, then the host's display name for the opening value, then the raw value.
     *  Opaque hosted route ids (`pr-` + hash) never reach the screen: they read as [retired]. */
    fun labelFor(value: String, retired: String): String {
        val label = groups.flatMap { it.options }.find { it.value == value }?.label
            ?: valueLabel.takeIf { value == this.value && it.isNotEmpty() } ?: value
        return if (OPAQUE_ID.matches(label.trim())) retired else label
    }
    companion object { val OPAQUE_ID = Regex("^pr-[a-f0-9]{32,}$", RegexOption.IGNORE_CASE) }
}
internal data class ModelPickerPayload(
    val requestId: String, val title: String, val fields: List<PickerField>,
    val labels: Map<String, String>, val dark: Boolean, val accent: String, val footnote: String,
    val thinkingVariants: List<PickerField> = emptyList(),
    val palette: SheetTheme? = null,
) {
    fun initialValues() = fields.associate { it.id to it.value }
    fun thinkingFor(model: String?): PickerField? {
        val index = fields.first().groups.asSequence().flatMap { it.options }.find { it.value == model }?.thinkingIndex
        return if (index != null) thinkingVariants[index] else fields.find { it.id == "thinking" }
    }
    // Preserve a temporary choice while browsing. Only an incompatible final selection
    // falls back to the opening preference, which the web host treats as unchanged.
    fun compatibleValues(values: Map<String, String>): Map<String, String> {
        val level = values["thinking"] ?: return values
        val target = thinkingFor(values["model"]) ?: return values
        if (target.groups.any { g -> g.options.any { it.value == level } }) return values
        return values + ("thinking" to initialValues().getValue("thinking"))
    }
    fun validValues(values: Map<String, String>): Boolean = values.keys == fields.map { it.id }.toSet() && fields.all { f ->
        val target = if (f.id == "thinking") thinkingFor(values["model"]) ?: f else f
        values[f.id] == f.value || target.groups.any { g -> g.options.any { it.value == values[f.id] } }
    }
    companion object {
        fun parse(json: JSONObject): ModelPickerPayload {
            require(json.toString().length <= 512_000) { "Picker payload too large" }
            fun str(obj: JSONObject, key: String, limit: Int = 256): String {
                val value = obj.get(key)
                require(value is String && value.length <= limit) { "Invalid $key" }
                return value
            }
            val id = str(json, "requestId", 80)
            require(id.isNotBlank()) { "Missing request identity" }
            val array = json.getJSONArray("fields")
            require(array.length() in 1..8) { "Invalid field count" }
            var total = 0
            fun parseField(f: JSONObject): PickerField {
                val groups = f.getJSONArray("groups")
                require(groups.length() <= 100)
                val valueLabel = if (f.has("valueLabel")) str(f, "valueLabel") else ""
                return PickerField(str(f, "id"), str(f, "label"), str(f, "value"), (0 until groups.length()).map { j ->
                    val g = groups.getJSONObject(j)
                    val options = g.getJSONArray("options")
                    total += options.length()
                    require(total <= 2000) { "Too many choices" }
                    PickerSection(str(g, "label"), (0 until options.length()).map { k ->
                        val o = options.getJSONObject(k)
                        PickerChoice(str(o, "value"), str(o, "label"), if (o.has("detail")) str(o, "detail", 2048) else "", if (o.has("badge")) str(o, "badge") else "",
                            if (o.has("thinkingIndex")) o.getInt("thinkingIndex") else null)
                    })
                }, valueLabel).also { field ->
                    val values = field.groups.flatMap { it.options }.map { it.value }
                    require(values.distinct().size == values.size) { "Duplicate option" }
                }
            }
            val fields = (0 until array.length()).map { parseField(array.getJSONObject(it)) }
            val variants = json.optJSONArray("thinkingVariants")?.let { list ->
                require(list.length() <= 256)
                (0 until list.length()).map { parseField(list.getJSONObject(it)).also { f -> require(f.id == "thinking") } }
            } ?: emptyList()
            require(fields.first().groups.flatMap { it.options }.all { it.thinkingIndex == null || it.thinkingIndex in variants.indices })
            require(fields.first().id == "model" && fields.map { it.id }.distinct().size == fields.size) { "Invalid field identities" }
            val labels = json.getJSONObject("labels")
            val theme = json.getJSONObject("theme")
            return ModelPickerPayload(id, str(json, "title"), fields,
                listOf("done", "search", "empty", "back", "advanced").associateWith { str(labels, it) } +
                    (if (labels.has("retired")) mapOf("retired" to str(labels, "retired")) else emptyMap()),
                theme.getBoolean("dark"), str(theme, "accent"), if (json.has("footnote")) str(json, "footnote", 4096) else "", variants,
                if (theme.has("surface")) NativeJson.theme(theme) else null)
        }
    }
}
