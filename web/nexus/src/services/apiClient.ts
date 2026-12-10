'use client';

import { AUTH_TOKEN_STORAGE_KEY } from '@/constants/playback';

// ÚNICO ponto de comunicação HTTP do frontend com o backend.
export function getAuthToken(): string | null {
  if (typeof window === 'undefined') return null;
  return localStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
}

export function setAuthToken(token: string): void {
  localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
}

export function clearAuthToken(): void {
  localStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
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
  let body = options.body as BodyInit | undefined;
  if (options.body && typeof options.body === 'object') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(options.body);
  }
  const response = await fetch(url, { ...options, headers, body });
  if (response.status === 401) {
    onUnauthorized?.();
    return null;
  }
  return response;
}
