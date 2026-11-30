package dev.openbot.android

import android.Manifest
import android.annotation.SuppressLint
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.webkit.ProfileStore
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONArray
import org.json.JSONObject
import kotlin.concurrent.thread

/**
 * OpenBot for Android: your OpenBot server's web app (its phone layout) in a
 * WebView, with push notifications, the share sheet, app shortcuts and an
 * optional fingerprint or screen-lock check.
 */
class MainActivity : AppCompatActivity() {
    private lateinit var profiles: Profiles
    private var web: WebView? = null
    private var lockView: View? = null
    private var backgroundSince = 0L

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        profiles = Profiles(this)
        Push.init(this)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val w = web
                if (w != null && w.canGoBack()) w.goBack() else finish()
            }
        })
        val profile = profiles.current
        if (profile == null) showPicker() else showWeb(profile, routeOf(intent))
        if (profiles.requireBiometrics) lock()
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val route = routeOf(intent) ?: return
        val w = web
        if (w != null) w.evaluateJavascript("location.hash = ${JSONObject.quote("#/$route")}", null)
        else profiles.current?.let { showWeb(it, route) }
    }

    override fun onStop() {
        super.onStop()
        backgroundSince = SystemClock.elapsedRealtime()
    }

    override fun onStart() {
        super.onStart()
        // Locked again after a minute away.
        if (profiles.requireBiometrics && backgroundSince > 0 && SystemClock.elapsedRealtime() - backgroundSince > 60_000) lock()
    }

    /** openbot://chats/abc, a shared text, or a notification's page: a route of the web app. */
    private fun routeOf(intent: Intent?): String? {
        intent ?: return null
        if (intent.action == Intent.ACTION_SEND) {
            val q = Uri.Builder()
            intent.getStringExtra(Intent.EXTRA_SUBJECT)?.let { q.appendQueryParameter("title", it) }
            intent.getStringExtra(Intent.EXTRA_TEXT)?.let { q.appendQueryParameter("text", it) }
            return "share" + (q.build().encodedQuery?.let { "?$it" } ?: "")
        }
        intent.data?.takeIf { it.scheme == "openbot" }?.let { uri ->
            return (uri.host ?: "") + (uri.encodedPath ?: "") + (uri.encodedQuery?.let { "?$it" } ?: "")
        }
        return intent.getStringExtra("url")?.removePrefix("#/")
    }

    // ---------- the server picker ----------

    private fun showPicker() {
        web?.destroy()
        web = null
        val pad = (24 * resources.displayMetrics.density).toInt()
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad * 3, pad, pad)
        }
        val title = TextView(this).apply {
            setText(R.string.picker_title)
            textSize = 22f
        }
        val explain = TextView(this).apply { setText(R.string.picker_hint) }
        val input = EditText(this).apply {
            hint = "bots.example.com"
            isSingleLine = true
            inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_VARIATION_URI
        }
        val error = TextView(this).apply { setTextColor(0xFFC2362F.toInt()) }
        val connect = Button(this).apply { setText(R.string.connect) }
        connect.setOnClickListener {
            val origin = Profiles.normalize(input.text.toString())
            if (origin == null) {
                error.text = "That is not a server address."
                return@setOnClickListener
            }
            connect.isEnabled = false
            error.text = ""
            thread {
                val ok = Api.check(origin)
                runOnUiThread {
                    connect.isEnabled = true
                    if (ok) showWeb(profiles.add(origin), null) else error.text = "No OpenBot server answers at $origin."
                }
            }
        }
        listOf(title, explain, input, connect, error).forEach { box.addView(it) }
        profiles.list.forEach { p ->
            box.addView(Button(this).apply {
                text = "Back to ${p.name}"
                setOnClickListener {
                    profiles.use(p.url)
                    showWeb(p, null)
                }
            })
        }
        setContentView(box)
    }

    // ---------- the web app ----------

    @SuppressLint("SetJavaScriptEnabled")
    private fun showWeb(profile: Profiles.Profile, route: String?) {
        web?.destroy()
        val w = WebView(this)
        web = w
        // Each server keeps its own cookies where the WebView supports profiles.
        val cookies: CookieManager = if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) {
            val p = ProfileStore.getInstance().getOrCreateProfile(profile.key)
            WebViewCompat.setProfile(w, profile.key)
            p.cookieManager
        } else {
            CookieManager.getInstance()
        }
        w.settings.javaScriptEnabled = true
        w.settings.domStorageEnabled = true
        val origin = profile.url
        w.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if ("${url.scheme}://${url.authority}" == origin) return false
                // Other sites open in the browser.
                runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                sessionChanged(profile, cookies.getCookie(origin))
            }
        }
        installBridge(w, profile)
        w.loadUrl("$origin/" + (route?.let { "#/$it" } ?: ""))
        setContentView(FrameLayout(this).apply { addView(w, ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT) })
    }

    /** The web app reports your bots (for shortcuts) and changes the app's settings, only from the server's pages. */
    private fun installBridge(w: WebView, profile: Profiles.Profile) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        ) return
        val origins = setOf(profile.url)
        WebViewCompat.addWebMessageListener(w, "openbotAndroid", origins) { _, message, _, _, _ ->
            val msg = runCatching { JSONObject(message.data ?: "") }.getOrNull() ?: return@addWebMessageListener
            when (msg.optString("type")) {
                "bots" -> updateShortcuts(msg.optJSONArray("bots") ?: JSONArray())
                "lock" -> profiles.requireBiometrics = msg.optBoolean("on")
                "chooseServer" -> {
                    profiles.clearCurrent()
                    showPicker()
                }
            }
        }
        val script = """
            (function () {
              var post = function (m) { openbotAndroid.postMessage(JSON.stringify(m)); };
              window.openbotApp = {
                platform: "android",
                requireBiometrics: ${profiles.requireBiometrics},
                setBots: function (bots) { post({ type: "bots", bots: bots }); },
                setRequireBiometrics: function (on) { post({ type: "lock", on: !!on }); },
                chooseServer: function () { post({ type: "chooseServer" }); }
              };
            })();
        """.trimIndent()
        WebViewCompat.addDocumentStartJavaScript(w, script, origins)
    }

    /** A new sign-in: keep the session for push and notification answers, and register for push. */
    private fun sessionChanged(profile: Profiles.Profile, cookieHeader: String?) {
        val token = cookieHeader?.split(";")?.map { it.trim() }?.firstOrNull { it.startsWith("openbot_session=") }?.substringAfter("=")
        if (token == profiles.token(profile.url)) return
        profiles.setToken(profile.url, token)
        if (token == null) return
        if (Build.VERSION.SDK_INT >= 33 && ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
        Push.register(this, profile.url, token)
    }

    /** "Ask <bot>" in the launcher's long-press menu, for the first bots. */
    private fun updateShortcuts(bots: JSONArray) {
        val max = ShortcutManagerCompat.getMaxShortcutCountPerActivity(this).coerceAtMost(4)
        val list = (0 until minOf(bots.length(), max)).mapNotNull { i ->
            val b = bots.optJSONObject(i) ?: return@mapNotNull null
            val id = b.optString("id").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            val name = b.optString("name", "bot")
            ShortcutInfoCompat.Builder(this, "bot-$id")
                .setShortLabel("Ask $name")
                .setIcon(IconCompat.createWithResource(this, R.mipmap.ic_launcher))
                .setIntent(Intent(Intent.ACTION_VIEW, Uri.parse("openbot://bots/$id"), this, MainActivity::class.java))
                .build()
        }
        runCatching { ShortcutManagerCompat.setDynamicShortcuts(this, list) }
    }

    // ---------- the lock ----------

    private fun lock() {
        if (lockView != null) return
        val box = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setBackgroundColor(0xFFEEF1F5.toInt())
            isClickable = true
        }
        box.addView(TextView(this).apply {
            setText(R.string.locked)
            textSize = 20f
        })
        box.addView(Button(this).apply {
            setText(R.string.unlock)
            setOnClickListener { askToUnlock() }
        })
        addContentView(box, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        lockView = box
        askToUnlock()
    }

    private fun unlock() {
        (lockView?.parent as? ViewGroup)?.removeView(lockView)
        lockView = null
    }

    private fun askToUnlock() {
        val prompt = BiometricPrompt(this, ContextCompat.getMainExecutor(this), object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = unlock()

            override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                // No screen lock or biometrics set up: nothing to unlock with.
                if (errorCode in listOf(BiometricPrompt.ERROR_NO_DEVICE_CREDENTIAL, BiometricPrompt.ERROR_NO_BIOMETRICS, BiometricPrompt.ERROR_HW_NOT_PRESENT, BiometricPrompt.ERROR_HW_UNAVAILABLE)) unlock()
            }
        })
        val info = BiometricPrompt.PromptInfo.Builder()
            .setTitle("Unlock OpenBot")
            .setAllowedAuthenticators(BIOMETRIC_WEAK or DEVICE_CREDENTIAL)
            .build()
        prompt.authenticate(info)
    }
}
