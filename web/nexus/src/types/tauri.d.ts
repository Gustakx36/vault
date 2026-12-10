// API global injetada pela casca Tauri no app desktop (VaultDesktop).
// Tipada como `any` de propósito: o projeto web não instala os pacotes do Tauri.
export {};

declare global {
  interface Window {
    __TAURI__?: any;
  }
}
