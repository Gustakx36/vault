package com.vaulttv

import android.view.KeyEvent
import android.widget.EditText
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.modules.core.DeviceEventManagerModule

/**
 * Encaminha teclas do controle remoto/teclado (D-pad, OK, mídia, atalhos) para o JS,
 * onde a navegação espacial de TV (portada do useTvNavigation web) as processa.
 * Teclas são CONSUMIDAS aqui para o foco nativo do Android não competir com o
 * sistema de foco próprio do app. BACK e volume seguem o fluxo normal do sistema
 * (BackHandler do RN cuida do BACK).
 */
class KeyEventModule(reactContext: ReactApplicationContext) : ReactContextBaseJavaModule(reactContext) {

  override fun getName() = "VaultKeyEvents"

  init {
    instance = this
  }

  companion object {
    private var instance: KeyEventModule? = null

    private val HANDLED_KEY_CODES = setOf(
      KeyEvent.KEYCODE_DPAD_UP,
      KeyEvent.KEYCODE_DPAD_DOWN,
      KeyEvent.KEYCODE_DPAD_LEFT,
      KeyEvent.KEYCODE_DPAD_RIGHT,
      KeyEvent.KEYCODE_DPAD_CENTER,
      KeyEvent.KEYCODE_ENTER,
      KeyEvent.KEYCODE_NUMPAD_ENTER,
      KeyEvent.KEYCODE_SPACE,
      KeyEvent.KEYCODE_ESCAPE,
      KeyEvent.KEYCODE_F,
      KeyEvent.KEYCODE_K,
      KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
      KeyEvent.KEYCODE_MEDIA_PLAY,
      KeyEvent.KEYCODE_MEDIA_PAUSE,
      KeyEvent.KEYCODE_MEDIA_FAST_FORWARD,
      KeyEvent.KEYCODE_MEDIA_REWIND,
    )

    /** Chamado pela MainActivity para cada KeyEvent. Retorna true se consumido. */
    fun handleKeyEvent(event: KeyEvent, focusedView: android.view.View?): Boolean {
      // Campo de texto focado E teclado aberto → deixa o IME trabalhar normalmente.
      // Sem essa checagem de IME, o foco nativo que a TV dá automaticamente ao
      // TextInput da busca engolia todo o D-pad e a navegação JS nunca ativava.
      if (focusedView is EditText && isImeVisible(focusedView)) return false
      if (event.keyCode !in HANDLED_KEY_CODES) return false

      val module = instance ?: return false
      val params = Arguments.createMap().apply {
        putInt("keyCode", event.keyCode)
        putString("action", if (event.action == KeyEvent.ACTION_UP) "up" else "down")
        putInt("repeatCount", event.repeatCount)
      }
      try {
        module.reactApplicationContext
          .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
          .emit("vaultKeyEvent", params)
      } catch (ignored: Exception) {
        return false
      }
      return true
    }

    private fun isImeVisible(view: android.view.View): Boolean {
      return try {
        ViewCompat.getRootWindowInsets(view)?.isVisible(WindowInsetsCompat.Type.ime()) == true
      } catch (ignored: Exception) {
        false
      }
    }
  }

  // Métodos vazios exigidos pelo NativeEventEmitter no lado JS
  @Suppress("UNUSED_PARAMETER")
  @com.facebook.react.bridge.ReactMethod
  fun addListener(eventName: String) {
  }

  @Suppress("UNUSED_PARAMETER")
  @com.facebook.react.bridge.ReactMethod
  fun removeListeners(count: Double) {
  }
}
