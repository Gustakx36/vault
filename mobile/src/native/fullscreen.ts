import { NativeModules } from 'react-native';

interface VaultFullscreenNative {
  enterFullscreen(): Promise<boolean>;
  exitFullscreen(): Promise<boolean>;
  setKeepScreenOn(keepOn: boolean): void;
  getIsFullscreen(): Promise<boolean>;
}

const native: VaultFullscreenNative = NativeModules.VaultFullscreen;

let fullscreenNow = false;

export async function enterFullscreen(): Promise<void> {
  try {
    await native.enterFullscreen();
    fullscreenNow = true;
  } catch {
    // sem activity — ignora
  }
}

export async function exitFullscreen(): Promise<void> {
  try {
    await native.exitFullscreen();
    fullscreenNow = false;
  } catch {
    // sem activity — ignora
  }
  // Dá tempo ao sistema de processar a saída antes de prosseguir (paridade com o web)
  await new Promise((resolve) => setTimeout(resolve, 300));
}

export function isFullscreen(): boolean {
  return fullscreenNow;
}

export function setKeepScreenOn(keepOn: boolean): void {
  try {
    native.setKeepScreenOn(keepOn);
  } catch {
    // sem activity — ignora
  }
}
