package com.forsion.tangu

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import com.tencent.connect.share.QQShare
import com.tencent.connect.share.QzoneShare
import com.tencent.tauth.IUiListener
import com.tencent.tauth.Tencent
import com.tencent.tauth.UiError
import java.lang.ref.WeakReference

class QQShareTarget(private val appId: String) : SocialShareTarget, IUiListener {
    // QQ Connect has one process-wide permission flag and a shared listener registry.
    private companion object {
        var active: WeakReference<QQShareTarget>? = null
    }

    private var done: ((Boolean?) -> Unit)? = null

    override fun launch(activity: Activity, card: SocialCard, result: (Boolean?) -> Unit) {
        check(active?.get() == null)
        active = WeakReference(this)
        Tencent.setIsPermissionGranted(true, Build.MODEL)
        val context = activity.applicationContext
        val sdk = checkNotNull(Tencent.createInstance(appId, context, "${context.packageName}.fileprovider"))
        val zone = card.channel == "qzone"
        check(if (zone) Tencent.isSupportPushToQZone(context) else Tencent.isSupportShareToQQ(context))
        val params = Bundle().apply {
            putString(QQShare.SHARE_TO_QQ_TITLE, card.title)
            putString(QQShare.SHARE_TO_QQ_SUMMARY, card.description)
            putString(QQShare.SHARE_TO_QQ_TARGET_URL, card.url)
            putString(QQShare.SHARE_TO_QQ_APP_NAME, activity.getString(R.string.app_name))
            if (zone) {
                putInt(QzoneShare.SHARE_TO_QZONE_KEY_TYPE, QzoneShare.SHARE_TO_QZONE_TYPE_IMAGE_TEXT)
                putStringArrayList(QzoneShare.SHARE_TO_QQ_IMAGE_URL, arrayListOf(card.imageUrl))
            } else {
                putInt(QQShare.SHARE_TO_QQ_KEY_TYPE, QQShare.SHARE_TO_QQ_TYPE_DEFAULT)
                putString(QQShare.SHARE_TO_QQ_IMAGE_URL, card.imageUrl)
            }
        }
        done = result
        QQShareCallbackActivity.pending = QQShareRoute(appId, zone)
        if (zone) sdk.shareToQzone(activity, params, this) else sdk.shareToQQ(activity, params, this)
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        Tencent.onActivityResultData(requestCode, resultCode, data, this)
    }

    override fun onComplete(data: Any?) { done?.invoke(true) }
    override fun onCancel() { done?.invoke(false) }
    override fun onError(error: UiError?) { done?.invoke(null) }
    override fun onWarning(code: Int) = Unit
    override fun close() {
        done = null
        if (active?.get() === this) {
            active = null
            QQShareCallbackActivity.pending = null
            Tencent.setIsPermissionGranted(false)
        }
    }
}
