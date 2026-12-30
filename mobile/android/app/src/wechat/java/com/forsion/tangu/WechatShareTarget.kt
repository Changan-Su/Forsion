package com.forsion.tangu

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import com.tencent.mm.opensdk.constants.Build
import com.tencent.mm.opensdk.modelbase.BaseReq
import com.tencent.mm.opensdk.modelbase.BaseResp
import com.tencent.mm.opensdk.modelmsg.SendMessageToWX
import com.tencent.mm.opensdk.modelmsg.WXMediaMessage
import com.tencent.mm.opensdk.modelmsg.WXWebpageObject
import com.tencent.mm.opensdk.openapi.IWXAPI
import com.tencent.mm.opensdk.openapi.IWXAPIEventHandler
import com.tencent.mm.opensdk.openapi.WXAPIFactory
import java.io.ByteArrayOutputStream
import java.lang.ref.WeakReference
import java.util.UUID

class WechatShareTarget(private val appId: String) : SocialShareTarget, IWXAPIEventHandler {
    private val transaction = UUID.randomUUID().toString()
    private var api: IWXAPI? = null
    private var done: ((Boolean?) -> Unit)? = null

    companion object {
        // A callback can start an exported activity even with no live, consented share.
        private var current: WeakReference<WechatShareTarget>? = null

        fun handle(intent: Intent) {
            val request = current?.get() ?: return
            request.api?.handleIntent(intent, request)
        }
    }

    override fun launch(activity: Activity, card: SocialCard, result: (Boolean?) -> Unit) {
        check(current?.get() == null)
        val wx = WXAPIFactory.createWXAPI(activity.applicationContext, appId, true)
        api = wx
        check(wx.isWXAppInstalled && wx.registerApp(appId))
        val timeline = card.channel == "timeline"
        if (timeline) check(wx.wxAppSupportAPI >= Build.TIMELINE_SUPPORTED_SDK_INT)
        val request = SendMessageToWX.Req().apply {
            transaction = this@WechatShareTarget.transaction
            scene = if (timeline) SendMessageToWX.Req.WXSceneTimeline else SendMessageToWX.Req.WXSceneSession
            message = WXMediaMessage(WXWebpageObject().apply { webpageUrl = card.url }).apply {
                title = card.title
                description = card.description
                // Use the bundled icon. Never fetch a caller-supplied thumbnail on the device.
                val bitmap = Bitmap.createBitmap(120, 120, Bitmap.Config.ARGB_8888)
                bitmap.eraseColor(Color.WHITE)
                activity.getDrawable(R.mipmap.ic_launcher)!!.apply {
                    setBounds(0, 0, bitmap.width, bitmap.height)
                    draw(Canvas(bitmap))
                }
                thumbData = ByteArrayOutputStream().also {
                    check(bitmap.compress(Bitmap.CompressFormat.JPEG, 90, it))
                }.toByteArray()
                check(thumbData.size <= 32 * 1024)
            }
        }
        done = result
        current = WeakReference(this)
        check(wx.sendReq(request))
    }

    override fun onReq(req: BaseReq) = Unit

    override fun onResp(resp: BaseResp) {
        if (resp !is SendMessageToWX.Resp || resp.transaction != transaction) return
        done?.invoke(when (resp.errCode) {
            BaseResp.ErrCode.ERR_OK -> true
            BaseResp.ErrCode.ERR_USER_CANCEL -> false
            else -> null
        })
    }

    override fun close() {
        if (current?.get() === this) current = null
        done = null
        api?.detach()
        api = null
    }
}
