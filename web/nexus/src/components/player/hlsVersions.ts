import Hls from 'hls.js';
import type { MediaPlaylist } from 'hls.js';
import { languageLabel } from '@/utils/formatters';

// Um master pode ter VÁRIAS VERSÕES do mesmo filme (ex.: legendado e dublado), cada uma
// com o próprio vídeo (#EXT-X-STREAM-INF) ligado ao próprio grupo de áudio (AUDIO="...").
// O menu de áudio lista as faixas de todas as versões (hls.allAudioTracks); escolher uma
// faixa de outra versão troca o vídeo junto. Master com um grupo só funciona como antes.

// NAME gerado pelo ffmpeg ("audio_1") não diz nada → rotula pelo idioma
export function audioTrackLabel(track: MediaPlaylist, index: number): string {
  const name = track.name || '';
  if (name && !/^audio_\d+$/i.test(name)) return name;
  return languageLabel(track.lang || '') || name || `Faixa ${index + 1}`;
}

export function hasAudioVersions(hls: Hls): boolean {
  return new Set(hls.allAudioTracks.map((track) => track.groupId)).size > 1;
}

function levelForAudioGroup(hls: Hls, groupId: string): number {
  return hls.levels.findIndex((level) => (level.audioGroups || []).includes(groupId));
}

// Faixa tocando agora (o mesmo objeto que está em allAudioTracks) ou null
export function currentAudioTrack(hls: Hls): MediaPlaylist | null {
  return hls.audioTracks[hls.audioTrack] || null;
}

export function selectAudioTrack(hls: Hls, track: MediaPlaylist): void {
  if (!hasAudioVersions(hls)) {
    const index = hls.audioTracks.indexOf(track);
    if (index >= 0 && hls.audioTrack !== index) hls.audioTrack = index;
    return;
  }
  const level = levelForAudioGroup(hls, track.groupId);
  if (currentAudioTrack(hls)?.groupId !== track.groupId) {
    // Ao mudar de grupo o hls.js escolhe sozinho a faixa do mesmo idioma da anterior
    // (logo após AUDIO_TRACKS_UPDATED, que já dispara dentro do setAudioOption): reaplica
    // a faixa pedida em seguida. Registrado ANTES do setAudioOption de propósito.
    hls.once(Hls.Events.AUDIO_TRACKS_UPDATED, () =>
      queueMicrotask(() => {
        const index = hls.audioTracks.indexOf(track);
        if (index >= 0 && hls.audioTrack !== index) hls.audioTrack = index;
      }),
    );
  }
  hls.setAudioOption(track);
  // currentLevel = troca imediata (descarta o buffer do vídeo da outra versão) e fixa o
  // vídeo: o ABR não pode pular de versão sozinho
  if (level >= 0 && hls.currentLevel !== level) hls.currentLevel = level;
}

// Faixa com esse idioma: primeiro na versão que está tocando, depois nas outras
export function findAudioByLanguage(hls: Hls, lang: string): MediaPlaylist | null {
  return hls.audioTracks.find((track) => track.lang === lang) || hls.allAudioTracks.find((track) => track.lang === lang) || null;
}

// No MANIFEST_PARSED: começa na versão do idioma preferido (ou na principal = 1º áudio
// do master) e fixa o vídeo dela.
export function startOnPreferredVersion(hls: Hls, preferredLang?: string): void {
  if (!hasAudioVersions(hls)) return;
  const all = hls.allAudioTracks;
  const track = (preferredLang && all.find((candidate) => candidate.lang === preferredLang)) || all[0];
  const level = levelForAudioGroup(hls, track.groupId);
  if (level < 0) return;
  hls.startLevel = level;
  hls.loadLevel = level;
  hls.setAudioOption(track);
}
