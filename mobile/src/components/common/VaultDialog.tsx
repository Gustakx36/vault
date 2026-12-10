import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { COLORS, FONTS } from '../../theme';
import { addKeyListener } from '../../native/keyEvents';
import { setDialogOpen } from '../../tv/tvNavigation';
import { HOLD_RELEASE_GRACE_MS } from '../../constants/playback';

// ── Diálogos com a identidade VAULT (equivalente ao SweetAlert2 .vault-swal) ────
// confirmDialog / vaultAlert / vaultPrompt são imperativos; o DialogHost renderiza.

export interface ConfirmDialogOptions {
  title: string;
  text?: string;
  confirmText?: string;
  cancelText?: string;
  icon?: 'warning' | 'question' | 'info' | 'error' | 'success';
  danger?: boolean;
}

interface DialogRequest {
  kind: 'confirm' | 'alert' | 'prompt';
  title: string;
  text?: string;
  confirmText: string;
  cancelText: string;
  danger: boolean;
  secureInput?: boolean;
  resolve: (result: { confirmed: boolean; value?: string }) => void;
}

let pushDialog: ((request: DialogRequest) => void) | null = null;
let dialogVisible = false;

export function isConfirmDialogVisible(): boolean {
  return dialogVisible;
}

export async function confirmDialog({
  title,
  text = '',
  confirmText = 'Confirmar',
  cancelText = 'Cancelar',
  danger = false,
}: ConfirmDialogOptions): Promise<boolean> {
  if (!pushDialog) return false;
  return new Promise((resolve) => {
    pushDialog!({
      kind: 'confirm',
      title,
      text,
      confirmText,
      cancelText,
      danger,
      resolve: ({ confirmed }) => resolve(confirmed),
    });
  });
}

export async function vaultAlert(title: string, text = ''): Promise<void> {
  if (!pushDialog) return;
  return new Promise((resolve) => {
    pushDialog!({
      kind: 'alert',
      title,
      text,
      confirmText: 'OK',
      cancelText: '',
      danger: false,
      resolve: () => resolve(),
    });
  });
}

export async function vaultPrompt(title: string, options: { secure?: boolean } = {}): Promise<string | null> {
  if (!pushDialog) return null;
  return new Promise((resolve) => {
    pushDialog!({
      kind: 'prompt',
      title,
      confirmText: 'Confirmar',
      cancelText: 'Cancelar',
      danger: false,
      secureInput: options.secure,
      resolve: ({ confirmed, value }) => resolve(confirmed ? value ?? '' : null),
    });
  });
}

export function DialogHost() {
  const [request, setRequest] = useState<DialogRequest | null>(null);
  const [inputValue, setInputValue] = useState('');
  // foco começa no Cancelar (paridade com focusCancel do SweetAlert)
  const [focusedButton, setFocusedButton] = useState<'confirm' | 'cancel'>('cancel');
  const requestRef = useRef<DialogRequest | null>(null);
  const focusedRef = useRef<'confirm' | 'cancel'>('cancel');
  const inputValueRef = useRef('');
  const settleRef = useRef<(confirmed: boolean) => void>(() => {});
  requestRef.current = request;
  focusedRef.current = focusedButton;
  inputValueRef.current = inputValue;

  useEffect(() => {
    pushDialog = (newRequest) => {
      setInputValue('');
      setFocusedButton(newRequest.kind === 'alert' ? 'confirm' : 'cancel');
      setRequest(newRequest);
      dialogVisible = true;
      setDialogOpen(true);
    };
    return () => {
      pushDialog = null;
    };
  }, []);

  useEffect(() => {
    if (!request) return;

    const settle = (confirmed: boolean) => {
      const active = requestRef.current;
      setRequest(null);
      dialogVisible = false;
      setDialogOpen(false);
      active?.resolve({ confirmed, value: inputValueRef.current });
    };
    settleRef.current = settle;

    const backSubscription = BackHandler.addEventListener('hardwareBackPress', () => {
      settle(false);
      return true;
    });
    // Controle remoto: ←/→ alterna botões, OK aciona, ESC cancela.
    // OK exige um aperto FRESCO: o Enter/OK ainda seguro que ABRIU o diálogo
    // (long-press do cw ou o down que acionou o botão) continua mandando
    // repeats/pares CEC — sem este filtro o diálogo fechava sozinho antes de
    // o usuário conseguir vê-lo. Só aceita OK depois de um up e fora do grace.
    let sawOkUp = false;
    let lastOkUpAt = 0;
    const removeKeys = addKeyListener((event) => {
      if (event.key === 'ok') {
        if (event.action !== 'down') {
          sawOkUp = true;
          lastOkUpAt = Date.now();
          return true;
        }
        if (event.repeatCount > 0) return true;
        if (!sawOkUp || Date.now() - lastOkUpAt < HOLD_RELEASE_GRACE_MS) return true;
        settle(requestRef.current?.kind === 'alert' ? true : focusedRef.current === 'confirm');
        return true;
      }
      if (event.action !== 'down') return true;
      if (event.key === 'left' || event.key === 'right' || event.key === 'up' || event.key === 'down') {
        if (requestRef.current?.kind !== 'alert') {
          setFocusedButton((current) => (current === 'confirm' ? 'cancel' : 'confirm'));
        }
        return true;
      }
      if (event.key === 'escape') {
        settle(false);
        return true;
      }
      return true; // engole todo o resto enquanto aberto
    });
    return () => {
      backSubscription.remove();
      removeKeys();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);

  if (!request) return null;

  return (
    <View style={styles.overlay}>
      <View style={styles.popup}>
        <Text style={styles.title}>{request.title}</Text>
        {Boolean(request.text) && <Text style={styles.text}>{request.text}</Text>}
        {request.kind === 'prompt' && (
          <TextInput
            style={styles.input}
            value={inputValue}
            onChangeText={setInputValue}
            secureTextEntry={request.secureInput}
            autoFocus
            placeholderTextColor={COLORS.muted}
          />
        )}
        <View style={styles.actions}>
          {request.kind !== 'alert' && (
            <TouchableOpacity
              style={[styles.button, styles.cancelButton, focusedButton === 'cancel' && styles.tvFocusRing]}
              onPress={() => settleRef.current(false)}
            >
              <Text style={styles.cancelLabel}>{request.cancelText}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity
            style={[
              styles.button,
              request.danger ? styles.dangerButton : styles.confirmButton,
              focusedButton === 'confirm' && styles.tvFocusRing,
            ]}
            onPress={() => settleRef.current(true)}
          >
            <Text style={request.danger ? styles.dangerLabel : styles.confirmLabel}>{request.confirmText}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10000,
    elevation: 24,
  },
  popup: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingVertical: 24,
    paddingHorizontal: 26,
    width: '85%',
    maxWidth: 420,
    alignItems: 'center',
  },
  title: {
    fontFamily: FONTS.bebas,
    fontSize: 24,
    letterSpacing: 2,
    color: COLORS.accent,
    textAlign: 'center',
  },
  text: {
    color: COLORS.muted,
    fontSize: 14.5,
    fontFamily: FONTS.regular,
    textAlign: 'center',
    marginTop: 10,
  },
  input: {
    alignSelf: 'stretch',
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 6,
    color: COLORS.text,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginTop: 14,
    fontFamily: FONTS.regular,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 19,
  },
  button: {
    borderRadius: 6,
    paddingVertical: 9,
    paddingHorizontal: 24,
    borderWidth: 1,
    borderColor: 'transparent',
  },
  confirmButton: { backgroundColor: COLORS.accent },
  dangerButton: { backgroundColor: COLORS.red },
  cancelButton: { backgroundColor: COLORS.surface2, borderColor: COLORS.border },
  confirmLabel: { color: '#000', fontFamily: FONTS.bold, fontSize: 14 },
  dangerLabel: { color: '#fff', fontFamily: FONTS.bold, fontSize: 14 },
  cancelLabel: { color: COLORS.text, fontFamily: FONTS.bold, fontSize: 14 },
  tvFocusRing: {
    borderColor: COLORS.green,
    borderWidth: 1,
    shadowColor: COLORS.green,
    shadowOpacity: 0.6,
    shadowRadius: 8,
    elevation: 6,
  },
});
