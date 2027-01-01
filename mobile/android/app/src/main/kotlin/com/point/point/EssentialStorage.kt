package com.point.point

import android.app.Activity
import android.content.Intent
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import io.flutter.plugin.common.MethodCall
import io.flutter.plugin.common.MethodChannel
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

// The application sandbox and Keystore namespace are separate for the staging APK.
class EssentialStorage(private val owner: Activity) {
    private val backupRequest = 6423
    private var pending: Pair<ByteArray, MethodChannel.Result>? = null
    private val alias = "cobrario.essential.v1"
    private val file = AtomicFile(File(owner.noBackupFilesDir, alias))
    private val limit = 8 * 1024 * 1024
    private val queue = java.util.concurrent.Executors.newSingleThreadExecutor()

    private fun key(create: Boolean): SecretKey {
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val current = keys.getKey(alias, null) as? SecretKey
        if (current != null) return current
        check(create && !file.baseFile.exists())
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(KeyGenParameterSpec.Builder(alias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build())
        return generator.generateKey()
    }

    private fun read(): ByteArray? {
        val bytes = try { file.readFully() } catch (e: java.io.FileNotFoundException) {
            if (file.baseFile.exists()) throw e
            return null
        }
        require(bytes.size in 29..(limit + 28))
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(false), GCMParameterSpec(128, bytes, 0, 12))
        return cipher.doFinal(bytes, 12, bytes.size - 12)
    }

    private fun write(data: ByteArray) {
        require(data.size in 1..limit)
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key(true))
        check(cipher.iv.size == 12)
        val bytes = cipher.iv + cipher.doFinal(data)
        val output = file.startWrite()
        try {
            output.write(bytes)
            output.fd.sync()
            file.finishWrite(output)
        } catch (e: Exception) {
            file.failWrite(output)
            throw e
        }
        check(file.readFully().contentEquals(bytes))
    }

    fun handle(call: MethodCall, result: MethodChannel.Result) {
        if (call.method == "export") {
            val data = call.arguments as? ByteArray
            if (pending != null || data == null || data.size !in 53..(limit + 52) ||
                !data.copyOfRange(0, 8).contentEquals("CBRES001".toByteArray())) {
                result.error("invalid", null, null)
                return
            }
            pending = data to result
            try {
                val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                    type = "application/octet-stream"
                    addCategory(Intent.CATEGORY_OPENABLE)
                    putExtra(Intent.EXTRA_LOCAL_ONLY, true)
                    putExtra(Intent.EXTRA_TITLE, "Cobrario-Esencial.cobrario")
                }
                owner.startActivityForResult(intent, backupRequest)
            } catch (_: Exception) {
                pending = null
                result.error("export", null, null)
            }
            return
        }
        queue.execute {
            try {
                when (call.method) {
                    "read" -> result.success(read())
                    "write" -> { write(call.arguments as ByteArray); result.success(true) }
                    else -> result.notImplemented()
                }
            } catch (_: Exception) { result.error("storage", null, null) }
        }
    }

    fun onResult(request: Int, status: Int, data: Intent?): Boolean {
        if (request != backupRequest) return false
        val (bytes, reply) = pending ?: return true
        pending = null
        val uri = data?.data
        if (status != Activity.RESULT_OK || uri?.scheme != "content") reply.success(false)
        else queue.execute {
            try {
                checkNotNull(owner.contentResolver.openOutputStream(uri, "wt")).use { it.write(bytes) }
                reply.success(true)
            } catch (_: Exception) { reply.error("export", null, null) }
        }
        return true
    }

    fun close() {
        pending?.second?.success(false)
        pending = null
        queue.shutdown()
    }
}
