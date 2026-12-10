import React, { useCallback, useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import QRCode from 'react-native-qrcode-svg';
import { COLORS, FONTS } from '../../theme';
import { QR_LOGIN_POLL_INTERVAL_MS } from '../../constants/qrLogin';
import { authController } from '../../controllers/authController';
import { qrLoginController, type QrLoginSessionHandle } from '../../controllers/qrLoginController';
import { setLoginOverlayVisible, useFocusable } from '../../tv/tvNavigation';
import Spinner from '../common/Spinner';

type LoginMode = 'password' | 'qr';
type QrDisplayState = 'loading' | 'ready' | 'expired' | 'error';

export default function LoginOverlay({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [mode, setMode] = useState<LoginMode>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [qrState, setQrState] = useState<QrDisplayState>('loading');
  const [qrValue, setQrValue] = useState('');
  const qrSessionRef = useRef<QrLoginSessionHandle | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const modeRef = useRef<LoginMode>('password');
  modeRef.current = mode;

  const userInputRef = useRef<TextInput>(null);
  const passInputRef = useRef<TextInput>(null);

  // trap de foco da navegação de TV enquanto o login está na tela
  useEffect(() => {
    setLoginOverlayVisible(true);
    return () => setLoginOverlayVisible(false);
  }, []);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    pollTimerRef.current = null;
  }, []);

  const startQrSession = useCallback(async () => {
    stopPolling();
    setQrState('loading');
    setQrValue('');

    const session = await qrLoginController.createSession();
    if (!session || modeRef.current !== 'qr') {
      if (modeRef.current === 'qr') setQrState('error');
      return;
    }
    qrSessionRef.current = session;
    setQrValue(session.approvalUrl);
    setQrState('ready');

    pollTimerRef.current = setInterval(async () => {
      const activeSession = qrSessionRef.current;
      if (!activeSession || modeRef.current !== 'qr') {
        stopPolling();
        return;
      }
      const outcome = await qrLoginController.pollSession(activeSession);
      if (outcome === 'approved') {
        stopPolling();
        onLoggedIn();
      } else if (outcome === 'expired') {
        stopPolling();
        setQrState('expired');
      }
    }, QR_LOGIN_POLL_INTERVAL_MS);
  }, [onLoggedIn, stopPolling]);

  useEffect(() => {
    if (mode === 'qr') void startQrSession();
    else stopPolling();
    return stopPolling;
  }, [mode, startQrSession, stopPolling]);

  async function submitCredentials() {
    const trimmedUsername = username.trim();
    if (!trimmedUsername || !password) {
      setErrorMessage('Preencha todos os campos');
      return;
    }
    setSubmitting(true);
    try {
      const result = await authController.login(trimmedUsername, password);
      if (!result.ok) {
        setErrorMessage(result.errorMessage || 'Erro ao entrar');
        return;
      }
      onLoggedIn();
    } finally {
      setSubmitting(false);
    }
  }

  // ── Navegação de TV ────────────────────────────────────────────────────────────
  const userFocus = useFocusable({
    id: 'login-user',
    container: 'login-box',
    focusTextInput: () => userInputRef.current?.focus(),
    disabled: mode !== 'password',
  });
  const passFocus = useFocusable({
    id: 'login-pass',
    container: 'login-box',
    focusTextInput: () => passInputRef.current?.focus(),
    disabled: mode !== 'password',
  });
  const submitFocus = useFocusable({
    id: 'login-submit',
    container: 'login-box',
    onPress: () => void submitCredentials(),
    disabled: mode !== 'password',
  });
  const toggleFocus = useFocusable({
    id: 'login-toggle',
    container: 'login-box',
    onPress: () => {
      setErrorMessage('');
      setMode(mode === 'password' ? 'qr' : 'password');
    },
  });
  const retryFocus = useFocusable({
    id: 'login-qr-retry',
    container: 'login-box',
    onPress: () => void startQrSession(),
    disabled: mode !== 'qr' || (qrState !== 'expired' && qrState !== 'error'),
  });

  return (
    <View style={styles.overlay}>
      <View style={styles.box}>
        <Text style={styles.logo}>VAULT</Text>
        <Text style={styles.sub}>acesso restrito</Text>

        {mode === 'password' && (
          <>
            <View style={styles.formGroup}>
              <Text style={styles.label}>USUÁRIO</Text>
              <View ref={userFocus.ref} collapsable={false} style={userFocus.focused && styles.tvFocus}>
                <TextInput
                  ref={userInputRef}
                  style={styles.input}
                  value={username}
                  onChangeText={setUsername}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onSubmitEditing={() => passInputRef.current?.focus()}
                  placeholderTextColor={COLORS.muted}
                />
              </View>
            </View>
            <View style={styles.formGroup}>
              <Text style={styles.label}>SENHA</Text>
              <View ref={passFocus.ref} collapsable={false} style={passFocus.focused && styles.tvFocus}>
                <TextInput
                  ref={passInputRef}
                  style={styles.input}
                  value={password}
                  onChangeText={setPassword}
                  secureTextEntry
                  onSubmitEditing={() => void submitCredentials()}
                  placeholderTextColor={COLORS.muted}
                />
              </View>
            </View>
            <View ref={submitFocus.ref} collapsable={false} style={submitFocus.focused && styles.tvFocus}>
              <TouchableOpacity
                style={[styles.submitButton, submitting && { opacity: 0.6 }]}
                disabled={submitting}
                onPress={() => void submitCredentials()}
              >
                <Text style={styles.submitLabel}>{submitting ? 'Entrando...' : 'Entrar'}</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.error}>{errorMessage}</Text>
            <View ref={toggleFocus.ref} collapsable={false} style={toggleFocus.focused && styles.tvFocus}>
              <TouchableOpacity
                onPress={() => {
                  setErrorMessage('');
                  setMode('qr');
                }}
              >
                <Text style={styles.toggle}>Entrar com QR Code</Text>
              </TouchableOpacity>
            </View>
          </>
        )}

        {mode === 'qr' && (
          <>
            <View style={styles.qrBox}>
              {qrState === 'loading' && (
                <View style={styles.qrStatus}>
                  <Spinner size={14} />
                  <Text style={styles.qrStatusText}>Gerando QR Code...</Text>
                </View>
              )}
              {qrState === 'ready' && Boolean(qrValue) && (
                <>
                  <View style={styles.qrImageWrap}>
                    <QRCode value={qrValue} size={205} color="#0a0a0a" backgroundColor="#f0f0f0" />
                  </View>
                  <Text style={styles.qrHint}>
                    Aponte a câmera do celular para o código e confirme o login por lá
                  </Text>
                  <View style={styles.qrStatus}>
                    <Spinner size={14} />
                    <Text style={styles.qrStatusText}>Aguardando confirmação...</Text>
                  </View>
                </>
              )}
              {qrState === 'expired' && (
                <>
                  <Text style={styles.qrHint}>QR Code expirado</Text>
                  <View ref={retryFocus.ref} collapsable={false} style={[styles.fullWidth, retryFocus.focused && styles.tvFocus]}>
                    <TouchableOpacity style={styles.submitButton} onPress={() => void startQrSession()}>
                      <Text style={styles.submitLabel}>Gerar novo QR Code</Text>
                    </TouchableOpacity>
                  </View>
                </>
              )}
              {qrState === 'error' && (
                <>
                  <Text style={styles.qrHint}>Não foi possível gerar o QR Code</Text>
                  <View ref={retryFocus.ref} collapsable={false} style={[styles.fullWidth, retryFocus.focused && styles.tvFocus]}>
                    <TouchableOpacity style={styles.submitButton} onPress={() => void startQrSession()}>
                      <Text style={styles.submitLabel}>Tentar novamente</Text>
                    </TouchableOpacity>
                  </View>
                </>
              )}
            </View>
            <View ref={toggleFocus.ref} collapsable={false} style={toggleFocus.focused && styles.tvFocus}>
              <TouchableOpacity
                onPress={() => {
                  setErrorMessage('');
                  setMode('password');
                }}
              >
                <Text style={styles.toggle}>Entrar com usuário e senha</Text>
              </TouchableOpacity>
            </View>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: COLORS.bg,
    zIndex: 1000,
    elevation: 20,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  box: {
    backgroundColor: COLORS.surface,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingVertical: 40,
    paddingHorizontal: 32,
    width: '100%',
    maxWidth: 340,
  },
  logo: {
    fontFamily: FONTS.bebas,
    fontSize: 45,
    color: COLORS.accent,
    letterSpacing: 5,
    textAlign: 'center',
    marginBottom: 2,
  },
  sub: {
    textAlign: 'center',
    color: COLORS.muted,
    fontSize: 12.5,
    marginBottom: 32,
    letterSpacing: 0.5,
    fontFamily: FONTS.regular,
  },
  formGroup: { marginBottom: 16 },
  label: {
    fontSize: 11.5,
    color: COLORS.muted,
    marginBottom: 6,
    letterSpacing: 0.8,
    fontFamily: FONTS.regular,
  },
  input: {
    width: '100%',
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 6,
    paddingVertical: 10,
    paddingHorizontal: 14,
    color: COLORS.text,
    fontSize: 14.5,
    fontFamily: FONTS.regular,
  },
  submitButton: {
    width: '100%',
    backgroundColor: COLORS.accent,
    borderRadius: 6,
    paddingVertical: 12,
    marginTop: 8,
    alignItems: 'center',
  },
  submitLabel: {
    color: '#000',
    fontFamily: FONTS.bold,
    fontSize: 14.5,
    letterSpacing: 0.5,
  },
  error: {
    color: COLORS.red,
    fontSize: 12.5,
    textAlign: 'center',
    marginTop: 12,
    minHeight: 18,
    fontFamily: FONTS.regular,
  },
  toggle: {
    color: COLORS.muted,
    fontSize: 12.5,
    textAlign: 'center',
    marginTop: 10,
    textDecorationLine: 'underline',
    fontFamily: FONTS.regular,
  },
  qrBox: {
    alignItems: 'center',
    gap: 14,
    paddingTop: 6,
    paddingBottom: 10,
  },
  qrImageWrap: {
    padding: 8,
    backgroundColor: '#f0f0f0',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  qrHint: {
    color: COLORS.muted,
    fontSize: 12.5,
    textAlign: 'center',
    lineHeight: 19,
    fontFamily: FONTS.regular,
  },
  qrStatus: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 6,
  },
  qrStatusText: { color: COLORS.muted, fontSize: 12.5, fontFamily: FONTS.regular },
  fullWidth: { alignSelf: 'stretch' },
  tvFocus: {
    borderRadius: 6,
    borderWidth: 3,
    borderColor: COLORS.green,
    margin: -3,
  },
});
