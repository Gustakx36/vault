package com.vaulttv

import android.content.pm.ActivityInfo
import android.view.View
import android.view.WindowManager
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

/**
 * Fullscreen imersivo do player: trava em paisagem, esconde as barras do sistema
 * e mantém a tela acesa. Substitui o requestFullscreen()/wakeLock do app web —
 * aqui não existe limitação de gesto do navegador, então comandos vindos do
 * WebSocket também podem acionar fullscreen diretamente.
 */
class FullscreenModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

  override fun getName() = "VaultFullscreen"

  companion object {
    @Volatile var isFullscreen: Boolean = false
      private set

    private const val IMMERSIVE_FLAGS =
      View.SYSTEM_UI_FLAG_FULLSCREEN or
        View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
        View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
        View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
        View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
        View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION

    fun applyImmersiveIfNeeded(activity: android.app.Activity?) {
      if (isFullscreen && activity != null) {
        activity.window.decorView.systemUiVisibility = IMMERSIVE_FLAGS
      }
    }
  }

  @ReactMethod
  fun enterFullscreen(promise: Promise) {
    val activity = currentActivity
    if (activity == null) {
      promise.resolve(false)
      return
    }
    activity.runOnUiThread {
      activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
      activity.window.decorView.systemUiVisibility = IMMERSIVE_FLAGS
      activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      isFullscreen = true
      promise.resolve(true)
    }
  }

  @ReactMethod
  fun exitFullscreen(promise: Promise) {
    val activity = currentActivity
    if (activity == null) {
      promise.resolve(false)
      return
    }
    activity.runOnUiThread {
      activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
      activity.window.decorView.systemUiVisibility = 0
      activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      isFullscreen = false
      promise.resolve(true)
    }
  }

  @ReactMethod
  fun setKeepScreenOn(keepOn: Boolean) {
    val activity = currentActivity ?: return
    activity.runOnUiThread {
      if (keepOn) activity.window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
      else if (!isFullscreen) activity.window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
    }
  }

  @ReactMethod
  fun getIsFullscreen(promise: Promise) {
    promise.resolve(isFullscreen)
  }
}
