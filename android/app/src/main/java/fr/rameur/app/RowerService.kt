package fr.rameur.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothProfile
import android.bluetooth.BluetoothStatusCodes
import android.bluetooth.le.ScanCallback
import android.bluetooth.le.ScanFilter
import android.bluetooth.le.ScanResult
import android.bluetooth.le.ScanSettings
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.ParcelUuid
import android.os.PowerManager
import android.provider.Settings
import android.util.Base64
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.util.UUID
import kotlin.math.abs

/**
 * Service de premier plan : garde la connexion Bluetooth au rameur (protocole FTMS) même quand
 * Netflix, Deezer ou YouTube est au premier plan, et affiche la bulle de stats par-dessus.
 * Les trames brutes sont envoyées à la page (window.rameurNative.onData), qui les décode.
 */
@SuppressLint("MissingPermission")
class RowerService : Service() {

    companion object {
        const val ACTION_CONNECT = "connect"
        const val ACTION_AUTO = "auto"
        const val ACTION_DISCONNECT = "disconnect"
        const val ACTION_OVERLAY_ON = "overlay_on"
        const val ACTION_OVERLAY_OFF = "overlay_off"

        private fun uuid16(v: Int): UUID = UUID.fromString(String.format("0000%04x-0000-1000-8000-00805f9b34fb", v))
        private val FTMS = uuid16(0x1826)
        private val ROWER_DATA = uuid16(0x2AD1)
        private val CONTROL_POINT = uuid16(0x2AD9)
        private val CCCD = uuid16(0x2902)
        private const val NOTIF_ID = 1
        private const val CHANNEL = "rameur"
        private const val MAX_RETRIES = 60

        @Volatile var listener: ((String) -> Unit)? = null
        @Volatile var instance: RowerService? = null
        @Volatile var overlayOn = false

        fun command(ctx: Context, action: String) {
            val i = Intent(ctx, RowerService::class.java).setAction(action)
            ctx.startForegroundService(i)
        }

        fun js(code: String) { listener?.invoke(code) }

        fun emit(state: String, name: String) =
            js("window.rameurNative&&window.rameurNative.onState(${JSONObject.quote(state)},${JSONObject.quote(name)})")

        private fun prefs(ctx: Context) = ctx.getSharedPreferences("rameur", Context.MODE_PRIVATE)
        fun savedAddress(ctx: Context): String? = prefs(ctx).getString("address", null)
        fun forget(ctx: Context) = prefs(ctx).edit().remove("address").remove("deviceName").apply()
    }

    private val handler = Handler(Looper.getMainLooper())
    private var gatt: BluetoothGatt? = null
    private var connected = false
    private var manual = false
    private var retries = 0
    private var scanning = false
    private var deviceName = "rameur"
    private val ops = ArrayDeque<() -> Boolean>()
    private var wakeLock: PowerManager.WakeLock? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        deviceName = prefs(this).getString("deviceName", "rameur") ?: "rameur"
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL, "Connexion au rameur", NotificationManager.IMPORTANCE_LOW))
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (!startInForeground()) { stopSelf(); return START_NOT_STICKY }
        when (intent?.action) {
            ACTION_CONNECT -> { manual = false; retries = 0; connect() }
            ACTION_AUTO -> {
                manual = false
                if (connected) emit("connected", deviceName) else if (gatt == null && !scanning) { retries = 0; connect() }
            }
            ACTION_DISCONNECT -> { manual = true; handler.removeCallbacksAndMessages(null); stopScan(); closeGatt(); emit("disconnected", deviceName); stopIfIdle() }
            ACTION_OVERLAY_ON -> showOverlay()
            ACTION_OVERLAY_OFF -> { hideOverlay(); stopIfIdle() }
        }
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        manual = true
        handler.removeCallbacksAndMessages(null)
        stopScan()
        closeGatt()
        hideOverlay()
        setSessionLock(false)
        instance = null
        super.onDestroy()
    }

    // ---------- Notification de premier plan ----------
    private fun notification(text: String): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL)
            .setContentTitle("Rameur")
            .setContentText(text)
            .setSmallIcon(R.drawable.ic_stat)
            .setOngoing(true)
            .setContentIntent(open)
            .build()
    }

    private fun startInForeground(): Boolean = try {
        val n = notification(if (connected) "Connecté à $deviceName" else "Rameur actif")
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIF_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        else startForeground(NOTIF_ID, n)
        true
    } catch (e: Exception) {
        emit("permission", "")
        false
    }

    private fun updateNotification(text: String) =
        getSystemService(NotificationManager::class.java).notify(NOTIF_ID, notification(text))

    private fun stopIfIdle() {
        if (gatt == null && !scanning && !overlayOn && wakeLock == null) {
            stopForeground(STOP_FOREGROUND_REMOVE)
            stopSelf()
        }
    }

    fun setSessionLock(on: Boolean) {
        if (on && wakeLock == null) {
            wakeLock = (getSystemService(POWER_SERVICE) as PowerManager)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rameur:seance").apply { acquire(4 * 60 * 60 * 1000L) }
        } else if (!on) {
            wakeLock?.let { if (it.isHeld) it.release() }
            wakeLock = null
        }
    }

    // ---------- Bluetooth ----------
    private fun hasBluetoothPermission(): Boolean {
        val needed = if (Build.VERSION.SDK_INT >= 31) listOf(Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT)
        else listOf(Manifest.permission.ACCESS_FINE_LOCATION)
        return needed.all { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
    }

    private fun adapter(): BluetoothAdapter? = (getSystemService(BLUETOOTH_SERVICE) as BluetoothManager).adapter

    private fun connect() {
        val adapter = adapter()
        if (adapter == null || !adapter.isEnabled) { emit("bluetooth_off", deviceName); return }
        if (!hasBluetoothPermission()) { emit("permission", deviceName); return }
        val address = savedAddress(this)
        if (address != null) connectTo(adapter.getRemoteDevice(address)) else scan(adapter)
    }

    private fun connectTo(device: BluetoothDevice) {
        closeGatt()
        emit(if (retries == 0) "searching" else "reconnecting", deviceName)
        updateNotification("Recherche de $deviceName…")
        gatt = device.connectGatt(this, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
    }

    private val scanCallback = object : ScanCallback() {
        override fun onScanResult(callbackType: Int, result: ScanResult) {
            handler.post {
                if (!scanning) return@post
                stopScan()
                val device = result.device
                deviceName = device.name ?: result.scanRecord?.deviceName ?: "rameur"
                prefs(this@RowerService).edit()
                    .putString("address", device.address).putString("deviceName", deviceName).apply()
                connectTo(device)
            }
        }

        override fun onScanFailed(errorCode: Int) {
            handler.post { scanning = false; emit("notfound", deviceName); stopIfIdle() }
        }
    }

    private fun scan(adapter: BluetoothAdapter) {
        val scanner = adapter.bluetoothLeScanner ?: run { emit("bluetooth_off", deviceName); return }
        if (scanning) return
        scanning = true
        emit("searching", "rameur")
        updateNotification("Recherche du rameur…")
        val filter = ScanFilter.Builder().setServiceUuid(ParcelUuid(FTMS)).build()
        val settings = ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_LATENCY).build()
        scanner.startScan(listOf(filter), settings, scanCallback)
        handler.postDelayed({
            if (scanning) { stopScan(); emit("notfound", deviceName); stopIfIdle() }
        }, 20_000)
    }

    private fun stopScan() {
        if (!scanning) return
        scanning = false
        try { adapter()?.bluetoothLeScanner?.stopScan(scanCallback) } catch (_: Exception) { }
    }

    private fun closeGatt() {
        ops.clear()
        connected = false
        gatt?.let { try { it.disconnect(); it.close() } catch (_: Exception) { } }
        gatt = null
    }

    private fun scheduleRetry() {
        if (manual) return
        retries++
        if (retries > MAX_RETRIES) {
            emit("notfound", deviceName)
            updateNotification("Rameur introuvable")
            return
        }
        emit("reconnecting", deviceName)
        updateNotification("Reconnexion à $deviceName…")
        handler.postDelayed({ if (!manual && gatt == null) connect() }, 5_000)
    }

    private val gattCallback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            handler.post {
                if (g != gatt) { try { g.close() } catch (_: Exception) { }; return@post }
                if (newState == BluetoothProfile.STATE_CONNECTED) {
                    g.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
                    g.discoverServices()
                } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                    try { g.close() } catch (_: Exception) { }
                    gatt = null
                    connected = false
                    ops.clear()
                    if (manual) emit("disconnected", deviceName) else scheduleRetry()
                }
            }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            handler.post { if (g == gatt) setup(g) }
        }

        override fun onDescriptorWrite(g: BluetoothGatt, d: BluetoothGattDescriptor, status: Int) {
            handler.post { nextOp() }
        }

        override fun onCharacteristicWrite(g: BluetoothGatt, c: BluetoothGattCharacteristic, status: Int) {
            handler.post { nextOp() }
        }

        // Android 13 et plus
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray) {
            if (c.uuid == ROWER_DATA) onRowerData(value)
        }

        // Android 12 et moins
        @Deprecated("Deprecated in Java")
        override fun onCharacteristicChanged(g: BluetoothGatt, c: BluetoothGattCharacteristic) {
            @Suppress("DEPRECATION")
            val value = c.value ?: return
            if (c.uuid == ROWER_DATA) onRowerData(value)
        }
    }

    private fun onRowerData(bytes: ByteArray) {
        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        js("window.rameurNative&&window.rameurNative.onData('$b64')")
    }

    private fun setup(g: BluetoothGatt) {
        val service = g.getService(FTMS)
        val rower = service?.getCharacteristic(ROWER_DATA)
        if (rower == null) {
            emit("notfound", deviceName)
            manual = true
            closeGatt()
            forget(this)
            return
        }
        ops.clear()
        g.setCharacteristicNotification(rower, true)
        rower.getDescriptor(CCCD)?.let { d -> ops.add { writeDescriptor(g, d, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE) } }

        // Certains rameurs n'émettent qu'après « Request Control » (0x00) puis « Start » (0x07)
        service.getCharacteristic(CONTROL_POINT)?.let { cp ->
            g.setCharacteristicNotification(cp, true)
            cp.getDescriptor(CCCD)?.let { d -> ops.add { writeDescriptor(g, d, BluetoothGattDescriptor.ENABLE_INDICATION_VALUE) } }
            ops.add { writeCharacteristic(g, cp, byteArrayOf(0x00)) }
            ops.add { writeCharacteristic(g, cp, byteArrayOf(0x07)) }
        }

        connected = true
        retries = 0
        emit("connected", deviceName)
        updateNotification("Connecté à $deviceName")
        nextOp()
    }

    // Une seule opération GATT à la fois : la suivante part au retour de la précédente
    private fun nextOp() {
        while (ops.isNotEmpty()) {
            val op = ops.removeFirst()
            if (op()) return
        }
    }

    @Suppress("DEPRECATION")
    private fun writeDescriptor(g: BluetoothGatt, d: BluetoothGattDescriptor, value: ByteArray): Boolean =
        if (Build.VERSION.SDK_INT >= 33) g.writeDescriptor(d, value) == BluetoothStatusCodes.SUCCESS
        else { d.value = value; g.writeDescriptor(d) }

    @Suppress("DEPRECATION")
    private fun writeCharacteristic(g: BluetoothGatt, c: BluetoothGattCharacteristic, value: ByteArray): Boolean =
        if (Build.VERSION.SDK_INT >= 33)
            g.writeCharacteristic(c, value, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == BluetoothStatusCodes.SUCCESS
        else { c.value = value; c.writeType = BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT; g.writeCharacteristic(c) }

    // ---------- Bulle de stats ----------
    private var overlay: LinearLayout? = null
    private var overlayParams: WindowManager.LayoutParams? = null
    private lateinit var tvPace: TextView
    private lateinit var tvLine: TextView
    private lateinit var tvStep: TextView
    private lateinit var tvTarget: TextView
    private lateinit var details: LinearLayout
    private var compact = false

    private fun dp(v: Int) = (v * resources.displayMetrics.density).toInt()

    private fun text(sizeSp: Float, color: String, bold: Boolean = false) = TextView(this).apply {
        setTextSize(TypedValue.COMPLEX_UNIT_SP, sizeSp)
        setTextColor(Color.parseColor(color))
        if (bold) typeface = Typeface.DEFAULT_BOLD
        fontFeatureSettings = "tnum"
    }

    private fun showOverlay() {
        if (overlay != null || !Settings.canDrawOverlays(this)) { js("window.rameurNative&&window.rameurNative.onOverlay(${overlay != null})"); return }
        val wm = getSystemService(WINDOW_SERVICE) as WindowManager
        val store = prefs(this)

        tvPace = text(34f, "#E8EDF7", true)
        val close = text(16f, "#8A96AD").apply { text = "  ✕"; setOnClickListener { hideOverlay(); stopIfIdle() } }
        val top = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(tvPace)
            addView(text(12f, "#8A96AD").apply { text = " /500" })
            addView(View(this@RowerService), LinearLayout.LayoutParams(0, 1, 1f))
            addView(close)
        }
        tvLine = text(15f, "#E8EDF7", true)
        tvStep = text(13f, "#3EA6FF", true)
        tvTarget = text(12f, "#8A96AD")
        details = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(tvLine); addView(tvStep); addView(tvTarget)
        }
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(12), dp(6), dp(10), dp(8))
            background = GradientDrawable().apply { setColor(Color.parseColor("#E60B1220")); cornerRadius = dp(16).toFloat() }
            addView(top); addView(details)
        }
        tvPace.text = "–:––"

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = store.getInt("bubbleX", dp(16))
            y = store.getInt("bubbleY", dp(80))
        }

        // Glisser pour déplacer, toucher pour passer en mode réduit
        var downX = 0f; var downY = 0f; var startX = 0; var startY = 0
        root.setOnTouchListener { v, e ->
            when (e.action) {
                MotionEvent.ACTION_DOWN -> { downX = e.rawX; downY = e.rawY; startX = params.x; startY = params.y; true }
                MotionEvent.ACTION_MOVE -> {
                    params.x = startX + (e.rawX - downX).toInt()
                    params.y = startY + (e.rawY - downY).toInt()
                    wm.updateViewLayout(v, params); true
                }
                MotionEvent.ACTION_UP -> {
                    if (abs(e.rawX - downX) < dp(8) && abs(e.rawY - downY) < dp(8)) {
                        compact = !compact
                        details.visibility = if (compact) View.GONE else View.VISIBLE
                    } else store.edit().putInt("bubbleX", params.x).putInt("bubbleY", params.y).apply()
                    true
                }
                else -> false
            }
        }

        wm.addView(root, params)
        overlay = root
        overlayParams = params
        overlayOn = true
        js("window.rameurNative&&window.rameurNative.onOverlay(true)")
    }

    private fun hideOverlay() {
        overlay?.let { try { (getSystemService(WINDOW_SERVICE) as WindowManager).removeView(it) } catch (_: Exception) { } }
        overlay = null
        if (overlayOn) {
            overlayOn = false
            js("window.rameurNative&&window.rameurNative.onOverlay(false)")
        }
    }

    fun updateOverlay(json: String) {
        handler.post {
            if (overlay == null) return@post
            try {
                val o = JSONObject(json)
                tvPace.text = o.optString("pace", "–:––")
                tvPace.setTextColor(Color.parseColor(when (o.optString("paceState")) {
                    "ok" -> "#4ADE80"; "slow" -> "#FBBF24"; "fast" -> "#3EA6FF"; else -> "#E8EDF7"
                }))
                val hr = o.optString("hr")
                tvLine.text = "${o.optString("spm")} cps/min · ${o.optString("power")} W · ${o.optString("distance")} m · ${o.optString("time")}" +
                    (if (hr.isNotEmpty()) " · ♥ $hr" else "")
                val step = o.optJSONObject("step")
                if (step == null) {
                    tvStep.visibility = View.GONE; tvTarget.visibility = View.GONE
                } else {
                    tvStep.visibility = View.VISIBLE; tvTarget.visibility = View.VISIBLE
                    tvStep.text = "${step.optString("label").uppercase()}  ${step.optString("left")}"
                    tvStep.setTextColor(Color.parseColor(when (step.optString("kind")) {
                        "warmup", "cooldown" -> "#4ADE80"; "rest" -> "#FBBF24"; "work" -> "#FF7A59"; else -> "#3EA6FF"
                    }))
                    tvTarget.text = step.optString("target")
                }
            } catch (_: Exception) { }
        }
    }
}
