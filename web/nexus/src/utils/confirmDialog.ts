'use client';

import Swal from 'sweetalert2';

export interface ConfirmDialogOptions {
  title: string;
  text?: string;
  confirmText?: string;
  cancelText?: string;
  icon?: 'warning' | 'question' | 'info' | 'error' | 'success';
  danger?: boolean;
}

// Confirmação estilizada (SweetAlert2) com tema escuro do app.
export async function confirmDialog({
  title,
  text = '',
  confirmText = 'Confirmar',
  cancelText = 'Cancelar',
  icon = 'warning',
  danger = false,
}: ConfirmDialogOptions): Promise<boolean> {
  const result = await Swal.fire({
    title,
    text,
    icon,
    heightAuto: false, // não mexe na altura do <html> (evita pulo de layout)
    allowOutsideClick: false, // só fecha nos botões (evita fechar no clique/soltar)
    showCancelButton: true,
    reverseButtons: true,
    focusCancel: true,
    buttonsStyling: false, // usa o CSS .vault-swal (identidade do app)
    confirmButtonText: confirmText,
    cancelButtonText: cancelText,
    customClass: {
      popup: 'vault-swal' + (danger ? ' vault-danger' : ''),
      container: 'vault-swal-container',
    },
  });
  return result.isConfirmed;
}

export function isConfirmDialogVisible(): boolean {
  return Swal.isVisible();
}

// Aviso simples (só "OK") com o mesmo tema — o texto aceita quebras de linha e é sempre
// tratado como texto puro (nomes de pasta nunca viram HTML).
export async function messageDialog({
  title,
  text = '',
  icon = 'info',
}: {
  title: string;
  text?: string;
  icon?: 'warning' | 'info' | 'error' | 'success';
}): Promise<void> {
  const body = document.createElement('div');
  body.style.whiteSpace = 'pre-line';
  body.style.textAlign = 'left';
  body.style.wordBreak = 'break-word';
  body.textContent = text;
  await Swal.fire({
    title,
    html: text ? body : undefined,
    icon,
    heightAuto: false,
    buttonsStyling: false,
    confirmButtonText: 'OK',
    customClass: { popup: 'vault-swal', container: 'vault-swal-container' },
  });
}
