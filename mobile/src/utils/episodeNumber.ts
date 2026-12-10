import type { LibraryEpisode } from '../models/vaultAppState';

// ── Número REAL do episódio ─────────────────────────────────────────────────
// A UI numerava episódio pela POSIÇÃO na lista (index + 1), então uma série
// cujos arquivos começam no ep 3 aparecia como 1, 2, 3… O número certo está no
// nome do arquivo, e o servidor já o extrai com estas mesmas regras
// (`next/src/utils/episodeFilenameParser.ts`) — aqui é a porta para o app.
//
// Sem `path` (não existe no React Native): a extensão sai por regex.
export function parseEpisodeNumber(filename: string | null | undefined): number | null {
  // só extensão curta alfanumérica: evita comer o sufixo de nomes como
  // "Show 2.0 - S01E03", que não têm extensão
  const base = (filename || '').replace(/\.[A-Za-z0-9]{1,5}$/, '');
  if (!base) return null;

  const seasonEpisode = base.match(/[Ss](\d{1,2})[Ee](\d{1,3})/); // S01E05
  if (seasonEpisode) return parseInt(seasonEpisode[2], 10);

  const crossFormat = base.match(/(\d{1,2})x(\d{2,3})/i); // 1x05
  if (crossFormat) return parseInt(crossFormat[2], 10);

  const leadingNumber = base.match(/^(\d{1,3})[\s\-._]/); // "05 - Titulo"
  if (leadingNumber) return parseInt(leadingNumber[1], 10);

  const bareNumber = base.match(/^(\d{1,3})$/); // "05"
  if (bareNumber) return parseInt(bareNumber[1], 10);

  return null;
}

// `file` é a fonte mais confiável (nome do arquivo/pasta no disco); `name` é o
// mesmo valor sem extensão no scan normal, e serve de reserva.
export function episodeNumberOf(episode: Pick<LibraryEpisode, 'file' | 'name'>): number | null {
  return parseEpisodeNumber(episode.file) ?? parseEpisodeNumber(episode.name);
}

// Número para exibir: o real quando dá para extrair, senão a posição na lista
// (nomes fora de padrão continuam numerados como antes, nunca em branco).
export function displayEpisodeNumber(
  episode: Pick<LibraryEpisode, 'file' | 'name'>,
  fallbackIndex: number,
): number {
  return episodeNumberOf(episode) ?? fallbackIndex + 1;
}
