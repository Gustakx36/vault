'use client';

// Ponte imperativa: o AdminPanel registra o abridor; o header invoca.
let registeredOpenAdminPanel: (() => void) | null = null;

export function registerAdminPanelOpener(opener: (() => void) | null): void {
  registeredOpenAdminPanel = opener;
}

export function openAdminPanel(): void {
  registeredOpenAdminPanel?.();
}
