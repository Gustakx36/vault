// Detecção do app desktop (casca Tauri/WebView2). A casca se identifica com o
// token "VaultDesktop" no User-Agent e roda com --autoplay-policy=no-user-gesture-required,
// ou seja, nela não há exigência de gesto do usuário para play/fullscreen.
export function isDesktopApp(): boolean {
  if (typeof navigator === 'undefined') return false;
  return navigator.userAgent.includes('VaultDesktop');
}
