'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { QR_LOGIN_POLL_INTERVAL_MS } from '@/constants/qrLogin';
import { authController } from '@/controllers/authController';
import { qrLoginController, type QrLoginSessionHandle } from '@/controllers/qrLoginController';

type LoginMode = 'password' | 'qr';
type QrDisplayState = 'loading' | 'ready' | 'expired' | 'error';

export default function LoginOverlay({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [mode, setMode] = useState<LoginMode>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [qrState, setQrState] = useState<QrDisplayState>('loading');
  const [qrImageDataUrl, setQrImageDataUrl] = useState('');
  const qrSessionRef = useRef<QrLoginSessionHandle | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const modeRef = useRef<LoginMode>('password');
  modeRef.current = mode;

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    pollTimerRef.current = null;
  }, []);

  const startQrSession = useCallback(async () => {
    stopPolling();
    setQrState('loading');
    setQrImageDataUrl('');

    const session = await qrLoginController.createSession();
    if (!session || modeRef.current !== 'qr') {
      if (modeRef.current === 'qr') setQrState('error');
      return;
    }
    qrSessionRef.current = session;

    try {
      const dataUrl = await QRCode.toDataURL(session.approvalUrl, {
        width: 220,
        margin: 1,
        color: { dark: '#0a0a0a', light: '#f0f0f0' },
      });
      setQrImageDataUrl(dataUrl);
      setQrState('ready');
    } catch {
      setQrState('error');
      return;
    }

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

  return (
    <div className="login-overlay" id="loginOverlay">
      <div className="login-box">
        <div className="login-logo">VAULT</div>
        <div className="login-sub">acesso restrito</div>

        {mode === 'password' && (
          <>
            <div className="form-group">
              <label>Usuário</label>
              <input
                type="text"
                id="loginUser"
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
                id="loginPass"
                autoComplete="current-password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void submitCredentials();
                }}
              />
            </div>
            <button className="btn-login" id="btnLogin" disabled={submitting} onClick={() => void submitCredentials()}>
              {submitting ? 'Entrando...' : 'Entrar'}
            </button>
            <div className="login-error" id="loginError">
              {errorMessage}
            </div>
            <div
              className="login-toggle"
              id="loginToggle"
              onClick={() => {
                setErrorMessage('');
                setMode('qr');
              }}
            >
              Entrar com QR Code
            </div>
          </>
        )}

        {mode === 'qr' && (
          <>
            <div className="qr-login-box">
              {qrState === 'loading' && (
                <div className="qr-login-status">
                  <div className="spinner" />
                  Gerando QR Code...
                </div>
              )}
              {qrState === 'ready' && qrImageDataUrl && (
                <>
                  <img className="qr-login-img" src={qrImageDataUrl} alt="QR Code de login" />
                  <div className="qr-login-hint">
                    Aponte a câmera do celular para o código e confirme o login por lá
                  </div>
                  <div className="qr-login-status">
                    <div className="spinner" />
                    Aguardando confirmação...
                  </div>
                </>
              )}
              {qrState === 'expired' && (
                <>
                  <div className="qr-login-hint">QR Code expirado</div>
                  <button className="btn-login" onClick={() => void startQrSession()}>
                    Gerar novo QR Code
                  </button>
                </>
              )}
              {qrState === 'error' && (
                <>
                  <div className="qr-login-hint">Não foi possível gerar o QR Code</div>
                  <button className="btn-login" onClick={() => void startQrSession()}>
                    Tentar novamente
                  </button>
                </>
              )}
            </div>
            <div
              className="login-toggle"
              id="loginToggle"
              onClick={() => {
                setErrorMessage('');
                setMode('password');
              }}
            >
              Entrar com usuário e senha
            </div>
          </>
        )}
      </div>
    </div>
  );
}
