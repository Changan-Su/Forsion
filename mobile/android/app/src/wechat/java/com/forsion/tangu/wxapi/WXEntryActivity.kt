package com.forsion.tangu.wxapi

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import com.forsion.tangu.WechatShareTarget

class WXEntryActivity : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        accept(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        accept(intent)
    }

    private fun accept(value: Intent?) {
        try {
            if (value != null) WechatShareTarget.handle(value)
        } catch (_: Exception) {
            // Ignore malformed external intents.
        } finally {
            finish()
        }
    }
}
