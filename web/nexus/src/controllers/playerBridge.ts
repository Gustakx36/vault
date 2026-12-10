'use client';

import type { LibraryDisplayItem } from '@/models/vaultAppState';

export interface OpenPlayerOptions {
  episodeUrl?: string;
  position?: number;
  defer?: boolean;
}

export interface HostPlayerState {
  playing: boolean;
  position: number;
  duration: number;
  subtitle: string;
  audio: string;
  item_key: string | null;
  item_poster: string | null;
  episode_url: string | null;
  episode_name: string | null;
  availableSubs: Array<{ lang: string; label: string }>;
  availableAudios: Array<{ lang: string; label: string }>;
  fullscreen: boolean;
  loading: boolean;
  subColor?: string;
  subSize?: number;
  subPos?: number;
}

export interface PlayerControllerApi {
  openPlayer(item: LibraryDisplayItem, options?: OpenPlayerOptions): void;
  closePlayer(options?: { openInfo?: boolean; skipInfo?: boolean }): void;
  isOpen(): boolean;
  play(): void;
  pause(): void;
  seekTo(positionSeconds: number): void;
  setVolume(volume: number): void;
  setSubtitle(lang: string): void;
  setAudioByLanguage(lang: string): void;
  requestFullscreenWithPrompt(): void;
  exitFullscreenAndEmit(): void;
  applySubtitleConfig(patch: { subColor?: string; subSize?: number; subPos?: number }): void;
  emitState(): void;
  buildHostState(): HostPlayerState;
}

// Ponte imperativa: o PlayerModal registra sua API aqui; catálogo/info/controle-remoto invocam.
// Equivale às funções globais (openPlayer, closePlayer, emitState...) do app original.
let registeredPlayerController: PlayerControllerApi | null = null;

export function registerPlayerController(controller: PlayerControllerApi | null): void {
  registeredPlayerController = controller;
}

export function playerController(): PlayerControllerApi | null {
  return registeredPlayerController;
}

let registeredOpenInfo: ((item: LibraryDisplayItem) => void) | null = null;

export function registerOpenInfoHandler(handler: ((item: LibraryDisplayItem) => void) | null): void {
  registeredOpenInfo = handler;
}

export function openInfoOverlay(item: LibraryDisplayItem): void {
  registeredOpenInfo?.(item);
}
