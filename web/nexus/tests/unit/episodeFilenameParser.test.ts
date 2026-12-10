import { describe, expect, it } from 'vitest';
import {
  parseSeasonEpisodeFromFilename,
  parseSeasonNumberFromDirName,
  stripEpisodeSuffixFromFolderName,
} from '@/utils/episodeFilenameParser';

describe('parseSeasonEpisodeFromFilename', () => {
  it('extrai S e E do padrão SxxExx', () => {
    expect(parseSeasonEpisodeFromFilename('S01E05.mp4')).toEqual({ s: 1, e: 5 });
    expect(parseSeasonEpisodeFromFilename('Show.s02e13.mkv')).toEqual({ s: 2, e: 13 });
  });

  it('extrai do padrão 1x05', () => {
    expect(parseSeasonEpisodeFromFilename('Serie 1x05.mp4')).toEqual({ s: 1, e: 5 });
    expect(parseSeasonEpisodeFromFilename('3x112.avi')).toEqual({ s: 3, e: 112 });
  });

  it('número solto no início vira episódio sem temporada', () => {
    expect(parseSeasonEpisodeFromFilename('05 - Titulo.mp4')).toEqual({ s: null, e: 5 });
    expect(parseSeasonEpisodeFromFilename('12.mkv')).toEqual({ s: null, e: 12 });
  });

  it('retorna null quando não há padrão', () => {
    expect(parseSeasonEpisodeFromFilename('Filme Qualquer (2021).mp4')).toBeNull();
  });
});

describe('parseSeasonNumberFromDirName', () => {
  it('extrai o número da pasta de temporada', () => {
    expect(parseSeasonNumberFromDirName('Temporada 3')).toBe(3);
    expect(parseSeasonNumberFromDirName('Season 12')).toBe(12);
  });

  it('sem número → temporada 1', () => {
    expect(parseSeasonNumberFromDirName('Especiais')).toBe(1);
  });
});

describe('stripEpisodeSuffixFromFolderName', () => {
  it('remove o sufixo " - SxxExx" de pastas de episódio soltas', () => {
    expect(stripEpisodeSuffixFromFolderName('Minha Serie - S01E02')).toBe('Minha Serie');
    expect(stripEpisodeSuffixFromFolderName('Outra – S10E113')).toBe('Outra');
  });

  it('mantém nomes sem o padrão', () => {
    expect(stripEpisodeSuffixFromFolderName('Duna (2021)')).toBe('Duna (2021)');
  });
});
