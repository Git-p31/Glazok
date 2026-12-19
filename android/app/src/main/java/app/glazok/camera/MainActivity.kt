package app.glazok.camera

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.view.WindowManager
import android.webkit.PermissionRequest
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat

/**
 * Glazok для Android: камера (index.html) в WebView.
 * Вся логика — та же веб-версия, что и в браузере (QR, эфир, фокус по точке, фонарик, ручные режимы),
 * приложение добавляет разрешения камеры/микрофона без вопросов браузера, экран не гаснет, своё окно и иконку.
 */
class MainActivity : ComponentActivity() {

    companion object {
        private const val SITE_HOST = "git-p31.github.io"
        private const val SITE_PATH = "/Glazok"
        private const val START_URL = "https://$SITE_HOST$SITE_PATH/?m=camera"
    }

    private lateinit var web: WebView
    private var pendingRequest: PermissionRequest? = null
    private var loadFailed = false

    private val askPermissions =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { grantPending() }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        web = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#050508"))
            settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                cacheMode = WebSettings.LOAD_DEFAULT
                userAgentString = "$userAgentString GlazokAndroid/${BuildConfigCompat.versionName(this@MainActivity)}"
            }
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    runOnUiThread { handleWebPermission(request) }
                }

                override fun onPermissionRequestCanceled(request: PermissionRequest) {
                    if (pendingRequest == request) pendingRequest = null
                }
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                    val uri = request.url
                    if (isOwnSite(uri)) return false
                    // Внешние ссылки (инструкции, GitHub и т.п.) — в браузере.
                    try {
                        startActivity(Intent(Intent.ACTION_VIEW, uri))
                    } catch (_: ActivityNotFoundException) {
                    }
                    return true
                }

                override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                    if (url != null && isOwnSite(Uri.parse(url))) loadFailed = false
                }

                override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (request.isForMainFrame) {
                        loadFailed = true
                        view.loadDataWithBaseURL(null, offlinePage(), "text/html", "utf-8", null)
                    }
                }
            }
        }
        setContentView(web)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack() && !loadFailed) web.goBack() else finish()
            }
        })

        requestMissing()   // спрашиваем сразу, чтобы первый «Подключиться» не упирался в диалог

        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl(urlFrom(intent) ?: START_URL)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        // QR монитора открыт системной камерой, когда приложение уже запущено.
        urlFrom(intent)?.let { loadFailed = false; web.loadUrl(it) }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    override fun onDestroy() {
        web.destroy()
        super.onDestroy()
    }

    // ---------- разрешения ----------

    private fun requiredFor(resources: Array<String>): List<String> = buildList {
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in resources) add(Manifest.permission.CAMERA)
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in resources) add(Manifest.permission.RECORD_AUDIO)
    }

    private fun granted(p: String) =
        ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    private fun requestMissing() {
        val missing = listOf(Manifest.permission.CAMERA, Manifest.permission.RECORD_AUDIO).filterNot(::granted)
        if (missing.isNotEmpty()) askPermissions.launch(missing.toTypedArray())
    }

    private fun handleWebPermission(request: PermissionRequest) {
        if (request.origin?.scheme != "https" || request.origin?.host != SITE_HOST) {
            request.deny(); return
        }
        pendingRequest?.deny()
        pendingRequest = request
        val missing = requiredFor(request.resources).filterNot(::granted)
        if (missing.isEmpty()) grantPending() else askPermissions.launch(missing.toTypedArray())
    }

    private fun grantPending() {
        val request = pendingRequest ?: return
        pendingRequest = null
        val allowed = request.resources.filter { res ->
            when (res) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> granted(Manifest.permission.CAMERA)
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> granted(Manifest.permission.RECORD_AUDIO)
                else -> false
            }
        }
        if (allowed.isEmpty()) request.deny() else request.grant(allowed.toTypedArray())
    }

    // ---------- адреса ----------

    private fun isOwnSite(uri: Uri?): Boolean =
        uri != null && uri.scheme == "https" && uri.host == SITE_HOST &&
            (uri.path ?: "").let { it == SITE_PATH || it.startsWith("$SITE_PATH/") }

    private fun urlFrom(intent: Intent?): String? {
        val uri = intent?.data ?: return null
        return if (intent.action == Intent.ACTION_VIEW && isOwnSite(uri)) uri.toString() else null
    }

    private fun offlinePage(): String = """
        <!doctype html><html lang="ru"><head><meta charset="utf-8">
        <meta name="viewport" content="width=device-width,initial-scale=1">
        <style>
          body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;
               background:#050508;color:#eee;font-family:sans-serif;text-align:center;padding:24px;box-sizing:border-box}
          button{margin-top:20px;padding:14px 28px;border:0;border-radius:12px;background:#ff6b4a;color:#fff;font-size:16px}
        </style></head><body><div>
          <h2>Нет подключения</h2>
          <p>Glazok нужен интернет, чтобы связаться с монитором.<br>Проверьте Wi-Fi или мобильные данные.</p>
          <button onclick="location.href='$START_URL'">Повторить</button>
        </div></body></html>
    """.trimIndent()
}

private object BuildConfigCompat {
    fun versionName(activity: ComponentActivity): String = try {
        activity.packageManager.getPackageInfo(activity.packageName, 0).versionName ?: "?"
    } catch (_: Exception) {
        "?"
    }
}
