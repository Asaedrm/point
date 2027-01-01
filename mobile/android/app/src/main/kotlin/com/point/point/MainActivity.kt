package com.point.point

import android.annotation.TargetApi
import android.Manifest
import android.content.pm.PackageManager
import android.location.LocationManager
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat
import androidx.core.location.LocationManagerCompat
import android.content.Intent
import android.net.Uri
import android.hardware.biometrics.BiometricManager
import android.hardware.biometrics.BiometricManager.Authenticators.BIOMETRIC_STRONG
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.CancellationSignal
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import io.flutter.embedding.android.FlutterActivity
import io.flutter.embedding.engine.FlutterEngine
import io.flutter.plugin.common.MethodChannel
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class MainActivity : FlutterActivity() {
    private val essential by lazy { EssentialStorage(this) }
    private val alias = "point.pos.biometric.v1"
    private val storage by lazy { getSharedPreferences(alias, MODE_PRIVATE) }
    private var pending: CancellationSignal? = null
    private val locationHandler = Handler(Looper.getMainLooper())
    private var locationReply: MethodChannel.Result? = null
    private var locationRequest: CancellationSignal? = null
    private val locationTimeout = Runnable { finishLocation(null, "unavailable") }
    private val locationPermissionId = 6408

    override fun configureFlutterEngine(flutterEngine: FlutterEngine) {
        super.configureFlutterEngine(flutterEngine)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "point/essential")
            .setMethodCallHandler(essential::handle)
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "point/branch-location")
            .setMethodCallHandler { call, result ->
                when {
                    call.method == "cancel" -> {
                        finishLocation(null, "cancelled")
                        result.success(null)
                    }
                    call.method != "current" -> result.notImplemented()
                    locationReply != null -> result.error("busy", null, null)
                    else -> {
                        locationReply = result
                        if (checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) ==
                            PackageManager.PERMISSION_GRANTED) readLocation()
                        else requestPermissions(arrayOf(Manifest.permission.ACCESS_COARSE_LOCATION), locationPermissionId)
                    }
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "point/sign-in")
            .setMethodCallHandler { call, result ->
                if (call.method != "open") {
                    result.notImplemented()
                    return@setMethodCallHandler
                }
                try {
                    val uri = Uri.parse(call.arguments as String)
                    require(uri.scheme == "https" &&
                        uri.encodedAuthority in setOf("accounts.google.com", "appleid.apple.com") &&
                        uri.fragment == null)
                    startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
                    result.success(true)
                } catch (_: Exception) {
                    result.error("browser", null, null)
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "point/share")
            .setMethodCallHandler { call, result ->
                if (call.method != "text") {
                    result.notImplemented()
                    return@setMethodCallHandler
                }
                val text = call.arguments as? String
                if (text.isNullOrBlank() || text.length > 60000) {
                    result.success(false)
                    return@setMethodCallHandler
                }
                try {
                    val share = Intent(Intent.ACTION_SEND)
                        .setType("text/plain")
                        .putExtra(Intent.EXTRA_TEXT, text)
                    startActivity(Intent.createChooser(share, "Compartir texto"))
                    result.success(true)
                } catch (_: Exception) {
                    result.success(false)
                }
            }
        MethodChannel(flutterEngine.dartExecutor.binaryMessenger, "point/biometrics")
            .setMethodCallHandler { call, result ->
                try {
                    when {
                        Build.VERSION.SDK_INT < 30 -> result.success(false)
                        call.method == "available" -> result.success(available())
                        call.method == "clear" -> {
                            pending?.cancel()
                            check(storage.edit().clear().commit())
                            keys().deleteEntry(alias)
                            result.success(null)
                        }
                        call.method == "save" -> prompt(call.arguments as String, result)
                        call.method == "read" -> prompt(null, result)
                        else -> result.notImplemented()
                    }
                } catch (_: Exception) {
                    pending = null
                    result.error("unavailable", null, null)
                }
            }
    }

    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        if (!essential.onResult(requestCode, resultCode, data)) super.onActivityResult(requestCode, resultCode, data)
    }

    override fun onDestroy() {
        essential.close()
        pending?.cancel()
        finishLocation(null, "cancelled")
        super.onDestroy()
    }

    override fun onStop() {
        if (locationRequest != null) finishLocation(null, "cancelled")
        super.onStop()
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == locationPermissionId && locationReply != null) {
            if (grantResults.firstOrNull() == PackageManager.PERMISSION_GRANTED) readLocation()
            else finishLocation(null, "denied")
        }
    }

    private fun finishLocation(value: List<Double>?, reason: String) {
        val reply = locationReply ?: return
        locationReply = null
        locationHandler.removeCallbacks(locationTimeout)
        locationRequest?.cancel()
        locationRequest = null
        if (value == null) reply.error(reason, null, null) else reply.success(value)
    }

    // One foreground fix, approximate permission only. No tracking service.
    private fun readLocation() {
        try {
            val manager = getSystemService(LocationManager::class.java)
            if (!manager.isProviderEnabled(LocationManager.NETWORK_PROVIDER)) {
                finishLocation(null, "unavailable")
                return
            }
            val signal = CancellationSignal()
            locationRequest = signal
            locationHandler.postDelayed(locationTimeout, 20000)
            LocationManagerCompat.getCurrentLocation(manager, LocationManager.NETWORK_PROVIDER,
                signal, ContextCompat.getMainExecutor(this)) { location ->
                if (locationRequest === signal) {
                    finishLocation(location?.let { listOf(it.latitude, it.longitude) }, "unavailable")
                }
            }
        } catch (_: Exception) {
            finishLocation(null, "unavailable")
        }
    }

    private fun keys() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    @TargetApi(30)
    private fun available() =
        getSystemService(BiometricManager::class.java).canAuthenticate(BIOMETRIC_STRONG) ==
            BiometricManager.BIOMETRIC_SUCCESS

    @TargetApi(30)
    private fun prompt(value: String?, reply: MethodChannel.Result) {
        if (pending != null || !available()) return reply.error("unavailable", null, null)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        val encrypted = if (value == null) {
            val key = keys().getKey(alias, null) as SecretKey
            val iv = Base64.decode(storage.getString("iv", ""), Base64.NO_WRAP)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, iv))
            Base64.decode(storage.getString("payload", ""), Base64.NO_WRAP)
        } else {
            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            generator.init(KeyGenParameterSpec.Builder(alias,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setUserAuthenticationRequired(true)
                .setUserAuthenticationParameters(0, KeyProperties.AUTH_BIOMETRIC_STRONG)
                .setInvalidatedByBiometricEnrollment(true)
                .build())
            cipher.init(Cipher.ENCRYPT_MODE, generator.generateKey())
            null
        }
        val signal = CancellationSignal()
        pending = signal
        val prompt = BiometricPrompt.Builder(this)
            .setAllowedAuthenticators(BIOMETRIC_STRONG)
            .setTitle(if (value == null) "Entrar a Cobrario" else "Activar el acceso rápido a Cobrario")
            .setNegativeButton("Cancelar", mainExecutor) { _, _ ->
                if (pending === signal) {
                    pending = null
                    reply.error("cancelled", null, null)
                }
            }.build()
        prompt.authenticate(BiometricPrompt.CryptoObject(cipher), signal, mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationError(code: Int, message: CharSequence) {
                    if (pending !== signal) return
                    pending = null
                    reply.error("cancelled", null, null)
                }
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    if (pending !== signal) return
                    pending = null
                    try {
                        check(!signal.isCanceled)
                        val authorized = checkNotNull(result.cryptoObject?.cipher)
                        if (value == null) {
                            reply.success(String(authorized.doFinal(checkNotNull(encrypted)), Charsets.UTF_8))
                        } else {
                            val bytes = authorized.doFinal(value.toByteArray())
                            check(storage.edit()
                                .putString("iv", Base64.encodeToString(authorized.iv, Base64.NO_WRAP))
                                .putString("payload", Base64.encodeToString(bytes, Base64.NO_WRAP)).commit())
                            reply.success(true)
                        }
                    } catch (_: Exception) {
                        reply.error("unavailable", null, null)
                    }
                }
            })
    }
}
