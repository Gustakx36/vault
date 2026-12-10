import { DeviceEventEmitter } from 'react-native';

// ── Teclas do controle remoto/teclado vindas do nativo ──────────────────────────
// Mapeia keyCodes do Android para os nomes semânticos que a navegação usa
// (mesmos conceitos do app web: setas, ok, back, atalhos de player).

export type VaultKey =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'ok'
  | 'space'
  | 'escape'
  | 'f'
  | 'k'
  | 'play_pause'
  | 'play'
  | 'pause'
  | 'fast_forward'
  | 'rewind';

export interface VaultKeyEvent {
  key: VaultKey;
  action: 'down' | 'up';
  repeatCount: number;
}

const KEY_BY_ANDROID_CODE: Record<number, VaultKey> = {
  19: 'up',
  20: 'down',
  21: 'left',
  22: 'right',
  23: 'ok', // DPAD_CENTER
  66: 'ok', // ENTER
  160: 'ok', // NUMPAD_ENTER
  62: 'space',
  111: 'escape',
  34: 'f',
  39: 'k',
  85: 'play_pause',
  126: 'play',
  127: 'pause',
  90: 'fast_forward',
  89: 'rewind',
};

export type KeyListener = (event: VaultKeyEvent) => boolean | void;

// Pilha de listeners: o último registrado tem prioridade (player sobre catálogo).
// Retornar true interrompe a propagação para os listeners abaixo.
const listeners: KeyListener[] = [];

export function addKeyListener(listener: KeyListener): () => void {
  listeners.push(listener);
  return () => {
    const index = listeners.indexOf(listener);
    if (index >= 0) listeners.splice(index, 1);
  };
}

DeviceEventEmitter.addListener(
  'vaultKeyEvent',
  (payload: { keyCode: number; action: 'down' | 'up'; repeatCount: number }) => {
    const key = KEY_BY_ANDROID_CODE[payload.keyCode];
    if (!key) return;
    const event: VaultKeyEvent = { key, action: payload.action, repeatCount: payload.repeatCount };
    for (let index = listeners.length - 1; index >= 0; index--) {
      if (listeners[index](event) === true) return;
    }
  },
);
