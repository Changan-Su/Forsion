package com.forsion.tangu

internal class QQShareRoute(appId: String, zone: Boolean) {
    private val scheme = "tencent$appId"
    private val action = if (zone) "action=shareToQzone" else "action=shareToQQ"

    fun accepts(callbackScheme: String?, fragment: String?): Boolean {
        if (callbackScheme != scheme || fragment == null || fragment.length > 16_384) return false
        val fields = fragment.split('&')
        return fields.singleOrNull { it.startsWith("action=") } == action &&
            fields.singleOrNull { it.startsWith("result=") } in setOf("result=complete", "result=cancel", "result=error")
    }
}
