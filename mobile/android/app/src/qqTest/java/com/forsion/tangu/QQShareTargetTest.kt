package com.forsion.tangu

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.test.core.app.ApplicationProvider
import com.tencent.connect.common.AssistActivity
import com.tencent.tauth.AuthActivity
import com.tencent.tauth.Tencent
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class QQShareTargetTest {
    @Test
    fun sdkLoadsOnAndroidXWithPrivateActivitiesAndDoesNotReportAnAbsentClient() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        fun exported(type: Class<*>) = app.packageManager.getActivityInfo(ComponentName(app, type), 0).exported
        assertFalse(exported(AuthActivity::class.java))
        assertFalse(exported(AssistActivity::class.java))
        assertTrue(exported(QQShareCallbackActivity::class.java))

        // QQ Connect 3.5.20 references support-v4's FragmentActivity during initialization.
        Tencent.setIsPermissionGranted(true, Build.MODEL)
        try {
            assertNotNull(Tencent.createInstance("12345678", app, "${app.packageName}.fileprovider"))
            assertFalse(Tencent.isSupportShareToQQ(app))
            assertFalse(Tencent.isSupportPushToQZone(app))
        } finally {
            Tencent.setIsPermissionGranted(false)
        }
    }

    @Test
    fun callbackRequiresAMatchingPendingShareAndOnlyForwardsTheUriOnce() {
        val uri = Uri.parse("tencent12345678://tauth.qq.com/#action=shareToQQ&result=cancel")
        fun attempt(): Intent? {
            val incoming = Intent(Intent.ACTION_VIEW, uri)
                .putExtra("unwanted", "stale")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            val callback = Robolectric.buildActivity(QQShareCallbackActivity::class.java, incoming).create().get()
            return Shadows.shadowOf(callback).nextStartedActivity
        }
        assertNull(attempt())
        QQShareCallbackActivity.pending = QQShareRoute("12345678", true)
        assertNull(attempt())
        QQShareCallbackActivity.pending = QQShareRoute("12345678", false)
        val forwarded = checkNotNull(attempt())
        assertEquals(AuthActivity::class.java.name, forwarded.component?.className)
        assertEquals(uri, forwarded.data)
        assertNull(forwarded.extras)
        assertEquals(0, forwarded.flags)
        assertNull(attempt())
    }
}
