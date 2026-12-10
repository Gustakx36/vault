'use client';

// Ponte imperativa: o RemoteControlOverlay registra o abridor; o header invoca.
let registeredOpenSessions: (() => void) | null = null;

export function registerRemoteSessionsOpener(opener: (() => void) | null): void {
  registeredOpenSessions = opener;
}

export function openRemoteSessions(): void {
  registeredOpenSessions?.();
}
