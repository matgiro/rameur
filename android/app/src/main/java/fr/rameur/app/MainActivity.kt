package fr.rameur.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.JavascriptInterface
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout

/**
 * Affiche l'appli Rameur du NUC dans une WebView et lui fournit un pont natif (window.RameurNative) :
 * Bluetooth en service de premier plan, bulle de stats par-dessus les autres applis, lancement d'applis.
 */
class MainActivity : Activity() {

    private lateinit var web: WebView
    private val prefs by lazy { getSharedPreferences("rameur", MODE_PRIVATE) }
    private var afterPermissions: (() -> Unit)? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var fullscreenView: View? = null
    private var serverDialogOpen = false

    // Voix : synthèse Android en français ; baisse le son de Netflix/Deezer pendant la phrase
    private var tts: TextToSpeech? = null
    private var ttsReady = false
    private val audio by lazy { getSystemService(AUDIO_SERVICE) as AudioManager }
    private val speechAttrs = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANCE_NAVIGATION_GUIDANCE)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
    private val focus by lazy {
        AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK).setAudioAttributes(speechAttrs).build()
    }

    private fun initVoice() {
        tts = TextToSpeech(this) { status -> onVoiceReady(status) }
    }

    private fun onVoiceReady(status: Int) {
        val engine = tts
        if (engine != null && status == TextToSpeech.SUCCESS) {
            val r = engine.setLanguage(Locale.FRANCE)
            ttsReady = r != TextToSpeech.LANG_MISSING_DATA && r != TextToSpeech.LANG_NOT_SUPPORTED
            engine.setAudioAttributes(speechAttrs)
            engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
                override fun onStart(utteranceId: String?) {}
                override fun onDone(utteranceId: String?) { audio.abandonAudioFocusRequest(focus) }
                @Deprecated("Deprecated in Java")
                override fun onError(utteranceId: String?) { audio.abandonAudioFocusRequest(focus) }
            })
        }
    }

    private fun say(text: String) {
        val engine = tts ?: return
        if (!ttsReady) return
        audio.requestAudioFocus(focus)
        engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, "rameur-" + System.currentTimeMillis())
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Barres système claires, assorties au thème de l'appli
        window.statusBarColor = Color.WHITE
        window.navigationBarColor = Color.parseColor("#F3F4F6")
        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility =
            View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR or View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR

        web = WebView(this)
        web.setBackgroundColor(Color.parseColor("#F3F4F6"))
        setContentView(web)

        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            allowFileAccess = false
        }
        // La page doit continuer à tourner quand Netflix ou Deezer est au premier plan
        web.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        web.addJavascriptInterface(Bridge(), "RameurNative")

        web.webViewClient = object : WebViewClient() {
            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) runOnUiThread { askServer("Le NUC ne répond pas à cette adresse (${error.description}).") }
            }

            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (url.scheme == "intent") {
                    try {
                        startActivity(Intent.parseUri(url.toString(), Intent.URI_INTENT_SCHEME).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    } catch (_: Exception) { }
                    return true
                }
                if (url.host == Uri.parse(serverUrl()).host) return false
                // Les autres sites s'ouvrent à l'extérieur : la page Rameur reste en place
                return try {
                    startActivity(Intent(Intent.ACTION_VIEW, url).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); true
                } catch (_: Exception) { false }
            }
        }

        web.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
                fileCallback?.onReceiveValue(null)
                fileCallback = callback
                return try {
                    @Suppress("DEPRECATION")
                    startActivityForResult(params.createIntent(), REQ_FILE); true
                } catch (_: Exception) { fileCallback = null; false }
            }

            override fun onShowCustomView(view: View, callback: CustomViewCallback) {
                fullscreenView = view
                (window.decorView as FrameLayout).addView(view, FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
            }

            override fun onHideCustomView() {
                fullscreenView?.let { (window.decorView as FrameLayout).removeView(it) }
                fullscreenView = null
            }
        }

        RowerService.listener = { js -> runOnUiThread { web.evaluateJavascript(js, null) } }
        initVoice()

        if (prefs.getString("server", null) == null) askServer(null) else web.loadUrl(serverUrl())
    }

    // La bulle ne s'affiche que quand Rameur n'est pas à l'écran
    override fun onResume() {
        super.onResume()
        RowerService.appInFront = true
        RowerService.instance?.refreshVisibility()
    }

    override fun onPause() {
        RowerService.appInFront = false
        RowerService.instance?.refreshVisibility()
        super.onPause()
    }

    override fun onDestroy() {
        tts?.shutdown()
        tts = null
        RowerService.listener = null
        super.onDestroy()
    }

    // Retour : page précédente, sinon on met l'appli en arrière-plan sans la fermer
    @Deprecated("Deprecated in Java")
    override fun onBackPressed() {
        when {
            fullscreenView != null -> web.webChromeClient?.onHideCustomView()
            web.canGoBack() -> web.goBack()
            else -> moveTaskToBack(true)
        }
    }

    @Deprecated("Deprecated in Java")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        @Suppress("DEPRECATION")
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode == REQ_FILE) {
            fileCallback?.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data))
            fileCallback = null
        }
    }

    // ---------- Adresse du NUC ----------
    private fun serverUrl(): String = prefs.getString("server", DEFAULT_SERVER) ?: DEFAULT_SERVER

    private fun askServer(message: String?) {
        if (serverDialogOpen) return
        serverDialogOpen = true
        val input = EditText(this).apply {
            setText(serverUrl())
            inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
            setSingleLine()
        }
        val frame = FrameLayout(this).apply {
            val p = (20 * resources.displayMetrics.density).toInt()
            setPadding(p, p / 2, p, 0)
            addView(input)
        }
        AlertDialog.Builder(this)
            .setTitle("Adresse de Rameur sur le NUC")
            .setMessage(message ?: "Exemple : http://192.168.1.27:3456")
            .setView(frame)
            .setCancelable(prefs.contains("server"))
            .setOnDismissListener { serverDialogOpen = false }
            .setPositiveButton("OK") { _, _ ->
                var url = input.text.toString().trim().trimEnd('/')
                if (!url.startsWith("http")) url = "http://$url"
                prefs.edit().putString("server", url).apply()
                web.loadUrl(url)
            }
            .show()
    }

    // ---------- Permissions ----------
    private fun bluetoothPermissions(): List<String> =
        if (Build.VERSION.SDK_INT >= 31) listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        else listOf(Manifest.permission.ACCESS_FINE_LOCATION)

    private fun granted(p: String) = checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED

    private fun withPermissions(action: () -> Unit) {
        val wanted = bluetoothPermissions().toMutableList()
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
        val missing = wanted.filterNot(::granted)
        if (missing.isEmpty()) return action()
        afterPermissions = action
        requestPermissions(missing.toTypedArray(), REQ_PERMISSIONS)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode != REQ_PERMISSIONS) return
        val action = afterPermissions
        afterPermissions = null
        if (bluetoothPermissions().all(::granted)) action?.invoke()
        else RowerService.emit("permission", "")
    }

    private fun bluetoothOn(): Boolean {
        val adapter: BluetoothAdapter? = (getSystemService(BLUETOOTH_SERVICE) as BluetoothManager).adapter
        if (adapter?.isEnabled == true) return true
        RowerService.emit("bluetooth_off", "")
        try {
            startActivity(Intent(BluetoothAdapter.ACTION_REQUEST_ENABLE))
        } catch (_: Exception) { }
        return false
    }

    private fun startRower(action: String) = withPermissions {
        if (action == RowerService.ACTION_CONNECT && !bluetoothOn()) return@withPermissions
        RowerService.command(this, action)
    }

    // ---------- Pont JavaScript ----------
    inner class Bridge {
        @JavascriptInterface fun connect() = runOnUiThread { startRower(RowerService.ACTION_CONNECT) }

        @JavascriptInterface fun autoConnect() = runOnUiThread {
            if (RowerService.savedAddress(this@MainActivity) != null) startRower(RowerService.ACTION_AUTO)
        }

        @JavascriptInterface fun disconnect() = runOnUiThread {
            if (RowerService.instance != null) RowerService.command(this@MainActivity, RowerService.ACTION_DISCONNECT)
            else RowerService.emit("disconnected", "")
        }

        @JavascriptInterface fun forget() = RowerService.forget(this@MainActivity)

        @JavascriptInterface fun overlayAllowed(): Boolean = Settings.canDrawOverlays(this@MainActivity)

        @JavascriptInterface fun overlayVisible(): Boolean = RowerService.overlayOn

        @JavascriptInterface fun showOverlay(show: Boolean) = runOnUiThread {
            if (!show) {
                if (RowerService.instance != null) RowerService.command(this@MainActivity, RowerService.ACTION_OVERLAY_OFF)
                return@runOnUiThread
            }
            if (!Settings.canDrawOverlays(this@MainActivity)) {
                AlertDialog.Builder(this@MainActivity)
                    .setTitle("Bulle de stats")
                    .setMessage("Pour afficher tes stats par-dessus Netflix ou YouTube, autorise Rameur à « s'afficher par-dessus d'autres applis », puis reviens ici et appuie de nouveau sur le bouton.")
                    .setPositiveButton("Ouvrir le réglage") { _, _ ->
                        startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName")))
                    }
                    .setNegativeButton("Plus tard", null)
                    .show()
                return@runOnUiThread
            }
            startRower(RowerService.ACTION_OVERLAY_ON)
        }

        @JavascriptInterface fun updateOverlay(json: String) { RowerService.instance?.updateOverlay(json) }

        @JavascriptInterface fun openApp(pkg: String): Boolean {
            val launch = packageManager.getLaunchIntentForPackage(pkg) ?: return false
            startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return true
        }

        @JavascriptInterface fun keepScreenOn(on: Boolean) = runOnUiThread {
            if (on) window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            else window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
            RowerService.instance?.setSessionLock(on)
        }

        @JavascriptInterface fun changeServer() = runOnUiThread { askServer(null) }

        @JavascriptInterface fun speak(text: String) = runOnUiThread { say(text) }

        @JavascriptInterface fun stopSpeaking() = runOnUiThread {
            tts?.stop()
            audio.abandonAudioFocusRequest(focus)
        }

        @JavascriptInterface fun serverUrl(): String = this@MainActivity.serverUrl()
    }

    companion object {
        private const val REQ_PERMISSIONS = 1
        private const val REQ_FILE = 2
        private const val DEFAULT_SERVER = "http://192.168.1.27:3456"
    }
}
