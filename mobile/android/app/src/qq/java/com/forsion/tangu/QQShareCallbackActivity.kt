package com.forsion.tangu

import android.app.Activity
import android.content.Intent
import android.os.Bundle

/** Only a share started after consent can hand a callback to the private SDK activity. */
class QQShareCallbackActivity : Activity() {
    companion object {
        internal var pending: QQShareRoute? = null
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        try {
            val route = pending ?: return
            val uri = intent.data ?: return
            if (intent.action != Intent.ACTION_VIEW || !route.accepts(uri.scheme, uri.encodedFragment)) return
            pending = null
            startActivity(Intent(Intent.ACTION_VIEW, uri, this, com.tencent.tauth.AuthActivity::class.java))
        } catch (_: Exception) {
            // Malformed callbacks do not report success.
        } finally {
            finish()
        }
    }
}
