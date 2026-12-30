package com.forsion.tangu

import android.app.Activity
import android.content.Intent
import android.content.res.Configuration
import android.os.Handler
import android.os.Looper
import android.text.SpannableStringBuilder
import android.text.method.LinkMovementMethod
import android.text.style.URLSpan
import android.webkit.WebView
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.core.text.inSpans
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.WebViewListener
import com.getcapacitor.annotation.CapacitorPlugin
import java.util.Locale
import java.util.concurrent.Executors
import java.util.concurrent.Future

/** Created only after consent. No result or cancellation is distinct from a launch error. */
interface SocialShareTarget {
    fun launch(activity: Activity, card: SocialCard, result: (Boolean?) -> Unit)
    fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {}
    fun close() {}
}

// QQ Connect's shareToQQ and shareToQzone use fixed request codes, including two for older clients.
@CapacitorPlugin(name = "SocialShare", requestCodes = [10103, 10104, 11103, 11104])
class SocialSharePlugin : Plugin() {
    private val main = Handler(Looper.getMainLooper())
    private var pending: PluginCall? = null
    private var dialog: AlertDialog? = null
    private var target: SocialShareTarget? = null
    private val io = Executors.newSingleThreadExecutor()
    private var lookup: Future<*>? = null
    private var observing = false
    private val page = object : WebViewListener() {
        override fun onPageStarted(webView: WebView) { finish(false) }
    }
    private val timeout = Runnable { finish(null) }
    private val returned = Runnable { finish(false) }

    @PluginMethod
    fun availability(call: PluginCall) {
        // Check build configuration only. Even installation checks must wait for consent.
        call.resolve(JSObject().put("wechat", BuildConfig.WECHAT_SHARE != null).put("qq", BuildConfig.QQ_SHARE != null))
    }

    @PluginMethod
    fun share(call: PluginCall) {
        val request = try {
            SocialCard.Request(call.getString("channel").orEmpty(), call.getString("url").orEmpty())
        } catch (_: IllegalArgumentException) {
            call.reject("Invalid public card", "INVALID_CARD")
            return
        }
        val factory = if (request.wechat) BuildConfig.WECHAT_SHARE else BuildConfig.QQ_SHARE
        if (factory == null) {
            call.reject("Sharing is not configured", "UNAVAILABLE")
            return
        }
        activity.runOnUiThread {
            if (pending != null || activity.isFinishing || activity.isDestroyed) {
                call.reject("Unable to start sharing", "UNAVAILABLE")
                return@runOnUiThread
            }
            if (!observing) { bridge.addWebViewListener(page); observing = true }
            pending = call
            try {
                val locale = call.getString("locale")
                dialog = confirm(request, locale) {
                    if (pending !== call || target != null || lookup != null) return@confirm
                    main.postDelayed(timeout, 8_000)
                    lookup = io.submit {
                        val card = try { request.load(locale) } catch (_: Exception) { null }
                        main.post {
                            if (pending !== call) return@post
                            main.removeCallbacks(timeout)
                            if (card == null) { finish(null); return@post }
                            if (activity.isFinishing || activity.isDestroyed || dialog?.isShowing != true) {
                                finish(false)
                                return@post
                            }
                            dialog?.dismiss()
                            dialog = null
                            try {
                                val sdk = factory.get()
                                target = sdk
                                main.postDelayed(timeout, 30_000)
                                sdk.launch(activity, card) { result ->
                                    main.post { if (target === sdk) finish(result) }
                                }
                            } catch (_: Exception) { finish(null) }
                        }
                    }
                }
            } catch (_: Exception) { finish(null) }
        }
    }

    private fun confirm(card: SocialCard.Request, language: String?, accept: () -> Unit): AlertDialog {
        val config = Configuration(activity.resources.configuration)
        if (language == "zh" || language == "en") config.setLocale(Locale.forLanguageTag(language))
        val res = activity.createConfigurationContext(config).resources
        val title = when (card.channel) {
            "wechat" -> R.string.social_wechat
            "timeline" -> R.string.social_timeline
            "qq" -> R.string.social_qq
            else -> R.string.social_qzone
        }
        val sdkPrivacy = if (card.wechat) "https://support.weixin.qq.com/cgi-bin/mmsupportacctnodeweb-bin/pages/RYiYJkLOrQwu0nb8"
            else "https://wiki.connect.qq.com/qq互联sdk隐私保护声明/"
        val privacy = "https://forsion.net/legal/privacy?lang=" + if (config.locales[0].language == "zh") "zh" else "en"
        val text = SpannableStringBuilder().apply {
            append(res.getString(if (card.wechat) R.string.social_wechat_consent else R.string.social_qq_consent))
            append("\n\n")
            inSpans(URLSpan(sdkPrivacy)) { append(res.getString(R.string.social_sdk_privacy)) }
            append("\n")
            inSpans(URLSpan(privacy)) { append(res.getString(R.string.social_privacy)) }
        }
        return AlertDialog.Builder(activity)
            .setTitle(res.getString(title))
            .setMessage(text)
            .setPositiveButton(res.getString(R.string.social_accept), null)
            .setNegativeButton(res.getString(android.R.string.cancel)) { _, _ -> finish(false) }
            .setOnCancelListener { finish(false) }
            .show().also { prompt ->
                prompt.findViewById<TextView>(android.R.id.message)?.movementMethod = LinkMovementMethod.getInstance()
                prompt.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener { button ->
                    button.isEnabled = false
                    prompt.getButton(AlertDialog.BUTTON_POSITIVE).text = res.getString(R.string.social_checking)
                    accept()
                }
            }
    }

    private fun finish(opened: Boolean?) {
        val call = pending ?: return
        pending = null
        lookup?.cancel(true)
        lookup = null
        dialog?.dismiss()
        dialog = null
        main.removeCallbacks(timeout)
        main.removeCallbacks(returned)
        try { target?.close() } catch (_: Exception) { /* The SDK must not strand the call on teardown. */ }
        target = null
        if (opened == null) call.reject("Unable to open the sharing app", "UNAVAILABLE")
        else call.resolve(JSObject().put("opened", opened))
    }

    @Deprecated("QQ Connect requires the original activity result")
    override fun handleOnActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        try { target?.onActivityResult(requestCode, resultCode, data) } catch (_: Exception) { finish(null) }
    }

    override fun handleOnPause() {
        if (target != null) main.removeCallbacks(timeout) else if (lookup != null) finish(false)
    }

    override fun handleOnResume() {
        // Some clients return to the caller without a callback. Do not infer delivery.
        if (target != null) main.postDelayed(returned, 1200)
    }

    override fun handleOnDestroy() {
        if (observing) bridge.removeWebViewListener(page)
        io.shutdownNow()
        finish(false)
    }
}
