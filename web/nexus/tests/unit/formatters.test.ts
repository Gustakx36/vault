import { describe, expect, it } from 'vitest';
import {
  displayTitleOf,
  episodeCountSummary,
  episodeNumberOf,
  formatClockTime,
  formatEpisodeLabel,
  formatPlaybackTime,
  languageLabel,
  normalizeForSearch,
} from '@/utils/formatters';
import type { LibraryDisplayItem } from '@/models/vaultAppState';

function buildSeries(): LibraryDisplayItem {
  return {
    key: 'anime:Teste',
    title: 'Teste',
    type: 'anime',
    stream_type: 'normal',
    url: '/stream/anime/Teste/Temporada%201/S01E01.mp4',
    episodes: [
      { name: 'S01E01', file: 'S01E01.mp4', season: 'Temporada 1', subtitles: [], url: '/e1' },
      { name: 'S01E02', file: 'S01E02.mp4', season: 'Temporada 1', subtitles: [], url: '/e2', tmdb_name: 'O Retorno' },
      { name: 'S02E01', file: 'S02E01.mp4', season: 'Temporada 2', subtitles: [], url: '/e3' },
    ],
  };
}

describe('formatPlaybackTime / formatClockTime', () => {
  it('formata mm:ss e hh:mm:ss', () => {
    expect(formatPlaybackTime(65)).toBe('1:05');
    expect(formatPlaybackTime(3671)).toBe('01:01:11');
  });

  it('formatClockTime lida com valores inválidos', () => {
    expect(formatClockTime(NaN)).toBe('0:00');
    expect(formatClockTime(-5)).toBe('0:00');
    expect(formatClockTime(125)).toBe('2:05');
  });
});

describe('languageLabel', () => {
  it('traduz códigos conhecidos e faz uppercase dos demais', () => {
    expect(languageLabel('pt-br')).toBe('Português (BR)');
    expect(languageLabel('eng')).toBe('English');
    expect(languageLabel('xyz')).toBe('XYZ');
  });
});

describe('displayTitleOf', () => {
  it('prioriza pt_title, respeita use_original_title', () => {
    expect(displayTitleOf({ title: 'Raw', pt_title: 'PT', original_title: 'Orig', use_original_title: false })).toBe('PT');
    expect(displayTitleOf({ title: 'Raw', pt_title: 'PT', original_title: 'Orig', use_original_title: true })).toBe('Orig');
    expect(displayTitleOf({ title: 'Raw', pt_title: null, original_title: null, use_original_title: false })).toBe('Raw');
  });
});

describe('episodeCountSummary / formatEpisodeLabel', () => {
  it('resume temporadas e episódios', () => {
    expect(episodeCountSummary(buildSeries())).toBe('2 temp · 3 ep');
  });

  it('monta o rótulo TX · EP N · Nome (tmdb_name prioritário, fallback para name)', () => {
    const series = buildSeries();
    expect(formatEpisodeLabel(series, series.episodes[1])).toBe('T1 · EP 2 · O Retorno');
    expect(formatEpisodeLabel(series, series.episodes[2])).toBe('T2 · EP 1 · S02E01');
  });

  it('episodeNumberOf usa o número real do arquivo, não a posição no array (ex: upload começando do ep 3)', () => {
    const startsAtEpisodeThree: LibraryDisplayItem = {
      ...buildSeries(),
      episodes: [
        { name: 'S01E03', file: 'S01E03.mp4', season: 'Temporada 1', subtitles: [], url: '/e3' },
        { name: 'S01E04', file: 'S01E04.mp4', season: 'Temporada 1', subtitles: [], url: '/e4' },
      ],
    };
    expect(episodeNumberOf(startsAtEpisodeThree.episodes[0], 1)).toBe(3);
    expect(formatEpisodeLabel(startsAtEpisodeThree, startsAtEpisodeThree.episodes[0])).toBe('T1 · EP 3 · S01E03');
  });

  it('episodeNumberOf cai no fallback de posição quando o nome não tem número reconhecível', () => {
    const unparsable = { name: 'Episodio Sem Numero', file: 'x.mp4', subtitles: [], url: '/e1' };
    expect(episodeNumberOf(unparsable, 5)).toBe(5);
  });
});

describe('normalizeForSearch', () => {
  it('remove acentos e baixa a caixa', () => {
    expect(normalizeForSearch('Ação & Coração')).toBe('acao & coracao');
  });
});
