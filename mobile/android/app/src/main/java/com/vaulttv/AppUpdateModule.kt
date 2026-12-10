package com.vaulttv

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.File
import java.io.FileOutputStream
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread

/**
 * Auto-update do app: baixa o APK novo do servidor VAULT para o cache e dispara
 * o instalador do Android (PackageInstaller via ACTION_VIEW + FileProvider).
 * Em Android 8+ instalar de "fonte desconhecida" exige permissão por-app
 * (REQUEST_INSTALL_PACKAGES): canRequestInstalls/openInstallPermissionSettings
 * cuidam do fluxo de pedir essa permissão ao usuário.
 */
class AppUpdateModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

  override fun getName() = "VaultAppUpdate"

  private fun emitProgress(received: Long, total: Long) {
    val params = Arguments.createMap().apply {
      putDouble("received", received.toDouble())
      putDouble("total", total.toDouble())
    }
    reactApplicationContext
      .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
      .emit("vaultUpdateProgress", params)
  }

  @ReactMethod
  fun canRequestInstalls(promise: Promise) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      promise.resolve(reactApplicationContext.packageManager.canRequestPackageInstalls())
    } else {
      promise.resolve(true) // < Android 8: permissão global de fontes desconhecidas
    }
  }

  @ReactMethod
  fun openInstallPermissionSettings(promise: Promise) {
    try {
      val intent = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        Intent(
          Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
          Uri.parse("package:" + reactApplicationContext.packageName),
        )
      } else {
        Intent(Settings.ACTION_SECURITY_SETTINGS)
      }
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      reactApplicationContext.startActivity(intent)
      promise.resolve(true)
    } catch (error: Exception) {
      promise.reject("open_settings_failed", error)
    }
  }

  @ReactMethod
  fun downloadAndInstall(url: String, promise: Promise) {
    thread {
      try {
        val updatesDir = File(reactApplicationContext.cacheDir, "updates")
        if (!updatesDir.exists()) updatesDir.mkdirs()
        // limpa downloads antigos (APKs de updates anteriores não servem mais)
        updatesDir.listFiles()?.forEach { it.delete() }
        val apkFile = File(updatesDir, "vault-update.apk")

        val connection = URL(url).openConnection() as HttpURLConnection
        connection.connectTimeout = 20000
        connection.readTimeout = 60000
        connection.connect()
        if (connection.responseCode !in 200..299) {
          promise.reject("download_failed", "HTTP " + connection.responseCode)
          return@thread
        }

        val total = connection.contentLengthLong
        var received = 0L
        var lastEmitted = 0L
        connection.inputStream.use { input ->
          FileOutputStream(apkFile).use { output ->
            val buffer = ByteArray(64 * 1024)
            while (true) {
              val read = input.read(buffer)
              if (read < 0) break
              output.write(buffer, 0, read)
              received += read
              // progresso a cada ~256 KB (não inundar a bridge)
              if (received - lastEmitted >= 256 * 1024) {
                lastEmitted = received
                emitProgress(received, total)
              }
            }
          }
        }
        emitProgress(received, if (total > 0) total else received)

        val apkUri = FileProvider.getUriForFile(
          reactApplicationContext,
          reactApplicationContext.packageName + ".fileprovider",
          apkFile,
        )
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
          setDataAndType(apkUri, "application/vnd.android.package-archive")
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
          addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        }
        reactApplicationContext.startActivity(installIntent)
        promise.resolve(true)
      } catch (error: Exception) {
        promise.reject("download_failed", error)
      }
    }
  }
}
