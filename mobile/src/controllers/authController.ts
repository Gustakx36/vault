import { apiFetch, apiUrl, clearAuthToken, getAuthToken, setAuthToken } from '../services/apiClient';
import { vaultAppState } from '../models/vaultAppState';

export interface LoginResult {
  ok: boolean;
  errorMessage?: string;
}

export const authController = {
  hasStoredSession(): boolean {
    return Boolean(getAuthToken());
  },

  async login(username: string, password: string): Promise<LoginResult> {
    return this.authenticate('/auth/login', username, password, 'Erro ao entrar');
  },

  async register(username: string, password: string): Promise<LoginResult> {
    return this.authenticate('/auth/register', username, password, 'Erro ao criar conta');
  },

  async authenticate(endpoint: string, username: string, password: string, defaultError: string): Promise<LoginResult> {
    try {
      const response = await fetch(apiUrl(endpoint), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      });
      const payload = await response.json();
      if (!response.ok) return { ok: false, errorMessage: payload.error || defaultError };
      setAuthToken(payload.token);
      return { ok: true };
    } catch {
      return { ok: false, errorMessage: 'Erro de conexão' };
    }
  },

  logout(): void {
    clearAuthToken();
    vaultAppState.isLoggedIn = false;
    vaultAppState.isAdmin = false;
    vaultAppState.notify();
  },

  // No app nativo não existe o botão de download do APK (equivale ao web
  // rodando como app instalado) — só a checagem de admin permanece.
  async checkAdmin(): Promise<void> {
    const adminResponse = await apiFetch('/admin/users').catch(() => null);
    if (adminResponse?.ok) {
      vaultAppState.isAdmin = true;
      vaultAppState.notify();
    }
  },
};
