package dev.openbot.android

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlin.concurrent.thread

/**
 * Push through FCM, when this build has a Firebase project (gradle.properties)
 * and the server's admin set up the same project's service account.
 */
object Push {
    private const val CHANNEL = "bots"

    private val configured: Boolean get() = BuildConfig.FCM_PROJECT_ID.isNotEmpty()

    fun init(context: Context) {
        if (Build.VERSION.SDK_INT >= 26) {
            val manager = context.getSystemService(NotificationManager::class.java)
            manager.createNotificationChannel(NotificationChannel(CHANNEL, context.getString(R.string.channel_name), NotificationManager.IMPORTANCE_HIGH))
        }
        if (!configured || FirebaseApp.getApps(context).isNotEmpty()) return
        val options = FirebaseOptions.Builder()
            .setProjectId(BuildConfig.FCM_PROJECT_ID)
            .setApplicationId(BuildConfig.FCM_APP_ID)
            .setApiKey(BuildConfig.FCM_API_KEY)
            .setGcmSenderId(BuildConfig.FCM_SENDER_ID)
            .build()
        FirebaseApp.initializeApp(context, options)
    }

    /** Sends this device's token to the server, if it can send to the Android app. */
    fun register(context: Context, server: String, session: String) {
        if (!configured) return
        FirebaseMessaging.getInstance().token.addOnSuccessListener { token -> upload(server, session, token) }
    }

    fun upload(server: String, session: String, token: String) {
        thread {
            val api = Api(server, session)
            if (api.androidPush()) runCatching { api.registerPush(token, "${Build.MANUFACTURER} ${Build.MODEL}".trim()) }
        }
    }

    /** A notification that opens its page, with Allow and Deny for approvals. */
    fun show(context: Context, title: String, body: String, url: String?, tag: String?, approvalId: String?) {
        val open = Intent(context, MainActivity::class.java).putExtra("url", url).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP)
        val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
        val builder = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(title)
            .setContentText(body)
            .setAutoCancel(true)
            .setContentIntent(PendingIntent.getActivity(context, (tag ?: title).hashCode(), open, flags))
        if (approvalId != null) {
            builder.setPriority(NotificationCompat.PRIORITY_HIGH)
            for ((label, allow) in listOf(R.string.allow to true, R.string.deny to false)) {
                val answer = Intent(context, ApprovalReceiver::class.java)
                    .putExtra("approvalId", approvalId)
                    .putExtra("allow", allow)
                    .putExtra("tag", tag)
                val pending = PendingIntent.getBroadcast(context, (approvalId + allow).hashCode(), answer, flags)
                builder.addAction(0, context.getString(label), pending)
            }
        }
        runCatching { NotificationManagerCompat.from(context).notify(tag, 0, builder.build()) }
    }
}

class PushService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        val profiles = Profiles(this)
        val p = profiles.current ?: return
        val session = profiles.token(p.url) ?: return
        Push.upload(p.url, session, token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val n = message.notification
        Push.show(
            this,
            n?.title ?: "OpenBot",
            n?.body ?: "",
            message.data["url"],
            message.data["tag"],
            message.data["approvalId"],
        )
    }
}

/** Allow or Deny, answered from the notification. */
class ApprovalReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val approvalId = intent.getStringExtra("approvalId") ?: return
        val allow = intent.getBooleanExtra("allow", false)
        val profiles = Profiles(context)
        val p = profiles.current ?: return
        val session = profiles.token(p.url) ?: return
        NotificationManagerCompat.from(context).cancel(intent.getStringExtra("tag"), 0)
        val done = goAsync()
        thread {
            runCatching { Api(p.url, session).decide(approvalId, allow) }
            done.finish()
        }
    }
}
