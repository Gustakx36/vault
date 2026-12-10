package com.vaulttv

import android.view.KeyEvent
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

class MainActivity : ReactActivity() {

  override fun getMainComponentName(): String = "VaultTV"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
      DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled)

  // Encaminha D-pad/OK/mídia para a navegação de TV em JS (portada do app web)
  override fun dispatchKeyEvent(event: KeyEvent): Boolean {
    if (KeyEventModule.handleKeyEvent(event, currentFocus)) return true
    return super.dispatchKeyEvent(event)
  }

  // Barras do sistema voltam escondidas ao retomar o app com o player em fullscreen
  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) FullscreenModule.applyImmersiveIfNeeded(this)
  }
}
