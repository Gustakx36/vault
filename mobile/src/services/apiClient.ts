import AsyncStorage from '@react-native-async-storage/async-storage';
import { AUTH_TOKEN_STORAGE_KEY } from '../constants/playback';
import { APP_ORIGIN } from '../constants/appConfig';

// ÚNICO ponto de comunicação HTTP do frontend com o backend.
// O token vive em memória (leitura síncrona, como o localStorage original)
// e é persistido no AsyncStorage.
let authTokenInMemory: string | null = null;

export async function loadStoredAuthToken(): Promise<string | null> {
  try {
    authTokenInMemory = await AsyncStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
  } catch {
    authTokenInMemory = null;
  }
  return authTokenInMemory;
}

export function getAuthToken(): string | null {
  return authTokenInMemory;
}

export function setAuthToken(token: string): void {
  authTokenInMemory = token;
  AsyncStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token).catch(() => {});
}

export function clearAuthToken(): void {
  authTokenInMemory = null;
  AsyncStorage.removeItem(AUTH_TOKEN_STORAGE_KEY).catch(() => {});
}

// Converte URLs relativas do app original ("/api/...") em absolutas no host do VAULT
export function apiUrl(url: string): string {
  if (/^https?:/i.test(url)) return url;
  return APP_ORIGIN + url;
}

let onUnauthorized: (() => void) | null = null;

export function registerUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

export interface ApiFetchOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
}

export async function apiFetch(url: string, options: ApiFetchOptions = {}): Promise<Response | null> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string>),
    Authorization: `Bearer ${getAuthToken()}`,
  };
  let body = options.body as RequestInit['body'];
  if (options.body && typeof options.body === 'object') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(apiUrl(url), { ...options, headers, body });
  if (response.status === 401) {
    onUnauthorized?.();
    return null;
  }
  return response;
}
