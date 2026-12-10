import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { COLORS, FONTS } from '../../theme';
import { authController } from '../../controllers/authController';
import { decodeUsernameFromStoredToken, qrLoginController } from '../../controllers/qrLoginController';
import { apiFetch, getAuthToken } from '../../services/apiClient';
import Spinner from '../common/Spinner';

type ApprovalStep = 'checking' | 'expired' | 'login' | 'confirm' | 'approving' | 'approved' | 'cancelled' | 'failed';

// Tela aberta via deep link https://<host>/qr/<id> (QR escaneado no celular)
export default function QrApprovalScreen({ qrId, onClose }: { qrId: string; onClose: () => void }) {
  const [step, setStep] = useState<ApprovalStep>('checking');
  const [displayUsername, setDisplayUsername] = useState<string | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    (async () => {
      const validity = await qrLoginController.fetchSessionValidity(qrId);
      if (validity !== 'pending') {
        setStep('expired');
        return;
      }
      const storedToken = getAuthToken();
      if (storedToken) {
        // Sessão local existe — valida contra o servidor antes de oferecer a confirmação
        const probe = await apiFetch('/api/prefs').catch(() => null);
        if (probe?.ok) {
          setDisplayUsername(decodeUsernameFromStoredToken(storedToken));
          setStep('confirm');
          return;
        }
      }
      setStep('login');
    })();
  }, [qrId]);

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
      setDisplayUsername(trimmedUsername);
      setStep('confirm');
    } finally {
      setSubmitting(false);
    }
  }

  async function approveLogin() {
    setStep('approving');
    const approved = await qrLoginController.approveSession(qrId);
    setStep(approved ? 'approved' : 'failed');
  }

  const doneSteps: ApprovalStep[] = ['approved', 'cancelled', 'failed', 'expired'];

  return (
    <View style={styles.overlay}>
      <View style={styles.box}>
        <Text style={styles.logo}>VAULT</Text>
        <Text style={styles.sub}>confirmação de login</Text>

        {step === 'checking' && (
          <View style={styles.statusRow}>
            <Spinner size={14} />
            <Text style={styles.statusText}>Verificando...</Text>
          </View>
        )}

        {step === 'expired' && (
          <Text style={styles.message}>
            Este QR Code expirou ou já foi utilizado.{'\n'}Gere um novo na tela de login e tente de novo.
          </Text>
        )}

        {step === 'login' && (
          <>
            <Text style={styles.message}>Entre com sua conta para autorizar o login na outra tela</Text>
            <View style={styles.formGroup}>
              <Text style={styles.label}>USUÁRIO</Text>
              <TextInput
                style={styles.input}
                value={username}
                onChangeText={setUsername}
                autoCapitalize="none"
                autoCorrect={false}
                placeholderTextColor={COLORS.muted}
              />
            </View>
            <View style={styles.formGroup}>
              <Text style={styles.label}>SENHA</Text>
              <TextInput
                style={styles.input}
                value={password}
                onChangeText={setPassword}
                secureTextEntry
                onSubmitEditing={() => void submitCredentials()}
                placeholderTextColor={COLORS.muted}
              />
            </View>
            <TouchableOpacity
              style={[styles.button, submitting && { opacity: 0.6 }]}
              disabled={submitting}
              onPress={() => void submitCredentials()}
            >
              <Text style={styles.buttonLabel}>{submitting ? 'Entrando...' : 'Entrar'}</Text>
            </TouchableOpacity>
            <Text style={styles.error}>{errorMessage}</Text>
          </>
        )}

        {step === 'confirm' && (
          <>
            <Text style={styles.message}>
              Entrar{displayUsername ? ' como ' : ''}
              {displayUsername ? <Text style={styles.strong}>{displayUsername}</Text> : null} na outra tela?
            </Text>
            <TouchableOpacity style={styles.button} onPress={() => void approveLogin()}>
              <Text style={styles.buttonLabel}>Confirmar login</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.button, styles.cancelButton]} onPress={() => setStep('cancelled')}>
              <Text style={styles.cancelLabel}>Cancelar</Text>
            </TouchableOpacity>
          </>
        )}

        {step === 'approving' && (
          <View style={styles.statusRow}>
            <Spinner size={14} />
            <Text style={styles.statusText}>Autorizando...</Text>
          </View>
        )}

        {step === 'approved' && (
          <Text style={[styles.message, styles.success]}>
            ✓ Login autorizado!{'\n'}A outra tela já está entrando.
          </Text>
        )}

        {step === 'cancelled' && <Text style={styles.message}>Nada foi feito.</Text>}

        {step === 'failed' && (
          <Text style={styles.message}>
            Não foi possível autorizar — o QR Code pode ter expirado.{'\n'}Gere um novo na tela de login.
          </Text>
        )}

        {doneSteps.includes(step) && (
          <TouchableOpacity style={[styles.button, styles.cancelButton]} onPress={onClose}>
            <Text style={styles.cancelLabel}>Voltar ao app</Text>
          </TouchableOpacity>
        )}
        {step === 'approved' && (
          <TouchableOpacity style={styles.button} onPress={onClose}>
            <Text style={styles.buttonLabel}>Continuar</Text>
          </TouchableOpacity>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: COLORS.bg,
    zIndex: 1200,
    elevation: 22,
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
    marginBottom: 24,
    letterSpacing: 0.5,
    fontFamily: FONTS.regular,
  },
  message: {
    color: COLORS.text,
    fontSize: 14.5,
    textAlign: 'center',
    lineHeight: 23,
    marginTop: 10,
    marginBottom: 18,
    fontFamily: FONTS.regular,
  },
  strong: { color: COLORS.accent, fontFamily: FONTS.bold },
  success: { color: COLORS.green },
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
  button: {
    width: '100%',
    backgroundColor: COLORS.accent,
    borderRadius: 6,
    paddingVertical: 12,
    marginTop: 8,
    alignItems: 'center',
  },
  buttonLabel: { color: '#000', fontFamily: FONTS.bold, fontSize: 14.5, letterSpacing: 0.5 },
  cancelButton: {
    backgroundColor: COLORS.surface2,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cancelLabel: { color: COLORS.text, fontFamily: FONTS.bold, fontSize: 14.5 },
  error: {
    color: COLORS.red,
    fontSize: 12.5,
    textAlign: 'center',
    marginTop: 12,
    minHeight: 18,
    fontFamily: FONTS.regular,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    paddingVertical: 8,
  },
  statusText: { color: COLORS.muted, fontSize: 12.5, fontFamily: FONTS.regular },
});
