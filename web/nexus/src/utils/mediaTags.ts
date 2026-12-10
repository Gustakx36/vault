// ── Tags de áudio/legenda do item ────────────────────────────────────────────
// Formato persistido em library_items.tags:
//   "Dublado<audio>,Leg EN<legenda>,Leg PT<legenda>"
// <audio>   → rótulo exibido no lugar do chip de áudio (Dublado/Legendado)
// <legenda> → cada entrada vira um chip de legenda

export interface ParsedMediaTags {
  audio: string | null;
  legendas: string[];
  audiotype: string | null;
}

const TAG_PATTERN = /^(.+)<(audio|legenda|audiotype)>$/i;

export function parseMediaTags(tags: string | null | undefined): ParsedMediaTags | null {
  if (!tags || !tags.trim()) return null;
  const parsed: ParsedMediaTags = { audio: null, legendas: [], audiotype: null };
  for (const part of tags.split('|')) {
    const match = part.trim().match(TAG_PATTERN);
    if (!match) continue;
    const label = match[1].trim();
    if (!label) continue;
    if (match[2].toLowerCase() === 'audio') {
      if (!parsed.audio) parsed.audio = label;
    } else if (match[2].toLowerCase() === 'audiotype') {
      if (!parsed.audiotype) parsed.audiotype = label;
    } else if (!parsed.legendas.includes(label)) {
      parsed.legendas.push(label);
    }
  }
  return parsed.audio || parsed.legendas.length > 0 || parsed.audiotype ? parsed : null;
}

// Converte a sondagem ao vivo (manifest/metadata) para o mesmo shape das tags
export function previewToTags(preview: { audioLangs: string[]; subtitleLangs: string[] }): ParsedMediaTags | null {
  const audio = preview.audioLangs.includes('pt') ? 'Dublado' : preview.subtitleLangs.length > 0 ? 'Legendado' : null;
  const legendas = preview.subtitleLangs
    .filter(Boolean)
    .map((lang) => `Leg ${lang === 'pt' ? 'PT' : lang === 'en' ? 'EN' : lang.toUpperCase()}`);
  const audiotype = null
  return audio || legendas.length > 0 ? { audio, legendas, audiotype } : null;
}
