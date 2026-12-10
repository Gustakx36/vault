'use client';

import { useEffect, useState } from 'react';
import { authController } from '@/controllers/authController';
import { decodeUsernameFromStoredToken, qrLoginController } from '@/controllers/qrLoginController';
import { apiFetch, getAuthToken } from '@/services/apiClient';

type ApprovalStep = 'checking' | 'expired' | 'login' | 'confirm' | 'approving' | 'approved' | 'cancelled' | 'failed';

export default function QrApprovalScreen({ qrId }: { qrId: string }) {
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

  return (
    <div className="login-overlay">
      <div className="login-box">
        <div className="login-logo">VAULT</div>
        <div className="login-sub">confirmação de login</div>

        {step === 'checking' && (
          <div className="qr-login-status">
            <div className="spinner" />
            Verificando...
          </div>
        )}

        {step === 'expired' && (
          <div className="qr-approval-message">
            Este QR Code expirou ou já foi utilizado.
            <br />
            Gere um novo na tela de login e tente de novo.
          </div>
        )}

        {step === 'login' && (
          <>
            <div className="qr-approval-message">Entre com sua conta para autorizar o login na outra tela</div>
            <div className="form-group">
              <label>Usuário</label>
              <input
                type="text"
                autoComplete="username"
                spellCheck={false}
                value={username}
                onChange={(event) => setUsername(event.target.value)}
              />
            </div>
            <div className="form-group">
              <label>Senha</label>
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void submitCredentials();
                }}
              />
            </div>
            <button className="btn-login" disabled={submitting} onClick={() => void submitCredentials()}>
              {submitting ? 'Entrando...' : 'Entrar'}
            </button>
            <div className="login-error">{errorMessage}</div>
          </>
        )}

        {step === 'confirm' && (
          <>
            <div className="qr-approval-message">
              Entrar{displayUsername ? <> como <strong>{displayUsername}</strong></> : ''} na outra tela?
            </div>
            <button className="btn-login" onClick={() => void approveLogin()}>
              Confirmar login
            </button>
            <button className="btn-login qr-approval-cancel" onClick={() => setStep('cancelled')}>
              Cancelar
            </button>
          </>
        )}

        {step === 'approving' && (
          <div className="qr-login-status">
            <div className="spinner" />
            Autorizando...
          </div>
        )}

        {step === 'approved' && (
          <div className="qr-approval-message qr-approval-success">
            ✓ Login autorizado!
            <br />A outra tela já está entrando. Pode fechar esta página.
          </div>
        )}

        {step === 'cancelled' && (
          <div className="qr-approval-message">
            Nada foi feito.
            <br />
            Pode fechar esta página.
          </div>
        )}

        {step === 'failed' && (
          <div className="qr-approval-message">
            Não foi possível autorizar — o QR Code pode ter expirado.
            <br />
            Gere um novo na tela de login.
          </div>
        )}
      </div>
    </div>
  );
}
