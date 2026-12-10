'use client';

import { useEffect, useRef, useState } from 'react';

import { isDesktopApp } from '@/utils/platform';

// Ponte imperativa: exibe prompt para obter gesto do usuário antes de requestFullscreen
let registeredShowPrompt: (() => void) | null = null;

export function showFullscreenPrompt(): void {
  // No app desktop o autoplay/fullscreen já está liberado por flag — não há
  // exigência de gesto, então segue direto como se o usuário tivesse aceitado.
  if (isDesktopApp()) {
    onPromptAccepted?.();
    return;
  }
  registeredShowPrompt?.();
}

let onPromptAccepted: (() => void) | null = null;

export function registerFullscreenPromptAcceptHandler(handler: (() => void) | null): void {
  onPromptAccepted = handler;
}

export default function FullscreenPrompt() {
  const [open, setOpen] = useState(false);
  const triggeringRef = useRef(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    registeredShowPrompt = () => {
      setOpen(true);
      requestAnimationFrame(() => buttonRef.current?.focus());
    };
    return () => {
      registeredShowPrompt = null;
    };
  }, []);

  useEffect(() => {
    if (!open) return;

    const acceptPrompt = () => {
      if (triggeringRef.current) return;
      triggeringRef.current = true;
      setOpen(false);
      onPromptAccepted?.();
      triggeringRef.current = false;
    };

    const keyHandler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        return;
      }
      event.preventDefault();
      acceptPrompt();
    };
    const pointerHandler = () => acceptPrompt();

    // rAF duplo garante que o pointerdown que abriu o prompt já propagou
    const rafId = requestAnimationFrame(() => {
      document.addEventListener('keydown', keyHandler);
      document.addEventListener('pointerdown', pointerHandler);
    });
    return () => {
      cancelAnimationFrame(rafId);
      document.removeEventListener('keydown', keyHandler);
      document.removeEventListener('pointerdown', pointerHandler);
    };
  }, [open]);

  return (
    <div className={'fs-prompt-overlay' + (open ? ' open' : '')} id="fsPromptOverlay">
      <div className="fs-prompt-box">
        <div className="fs-prompt-icon">⛶</div>
        <div className="fs-prompt-title">Tela Cheia</div>
        <div className="fs-prompt-desc">Toque na tela ou pressione qualquer tecla para entrar em tela cheia.</div>
        <button className="fs-prompt-btn" id="fsPromptBtn" ref={buttonRef}>
          Entrar em Tela Cheia
        </button>
      </div>
    </div>
  );
}
