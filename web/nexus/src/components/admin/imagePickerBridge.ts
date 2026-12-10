'use client';

// Ponte imperativa: o ImagePickerModal registra o abridor; o painel de mídia invoca.
export interface ImagePickerRequest {
  itemKey: string;
  itemTitle: string;
}

let registeredOpenImagePicker: ((request: ImagePickerRequest) => void) | null = null;

export function registerImagePickerOpener(opener: ((request: ImagePickerRequest) => void) | null): void {
  registeredOpenImagePicker = opener;
}

export function openImagePicker(request: ImagePickerRequest): void {
  registeredOpenImagePicker?.(request);
}
