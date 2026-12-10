'use client';

// ── Scroll lock (iOS-safe) ────────────────────────────────────────────────────
let lockedScrollY = 0;

export function lockScroll(): void {
  lockedScrollY = window.scrollY;
  document.body.style.overflow = 'hidden';
  document.body.style.position = 'fixed';
  document.body.style.top = `-${lockedScrollY}px`;
  document.body.style.width = '100%';
}

export function unlockScroll(): void {
  document.body.style.overflow = '';
  document.body.style.position = '';
  document.body.style.top = '';
  document.body.style.width = '';
  window.scrollTo(0, lockedScrollY);
}
