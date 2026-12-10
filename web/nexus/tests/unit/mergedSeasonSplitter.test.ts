import { describe, expect, it } from 'vitest';
import { splitMergedSeasonByFinales } from '@/utils/mergedSeasonSplitter';
import type { SeasonEpisodeDetailsMap } from '@/types/metadata';

function mergedSeason(episodeCount: number): SeasonEpisodeDetailsMap {
  const seasonMap: SeasonEpisodeDetailsMap = {};
  for (let n = 1; n <= episodeCount; n++) seasonMap[n] = { name: `Ep ${n}`, overview: null, still: null };
  return seasonMap;
}

describe('splitMergedSeasonByFinales', () => {
  // TMDB 220542: 60 eps na Temporada 1, finales em 24 e 48 (T3 ainda em exibição)
  const apothecary = mergedSeason(60);

  it('recorta a T3 tendo só ela localmente (ep relativo 1 → absoluto 49)', () => {
    const season3 = splitMergedSeasonByFinales(apothecary, [24, 48], 3);
    expect(season3[1].name).toBe('Ep 49');
    expect(season3[2].name).toBe('Ep 50');
    expect(season3[12].name).toBe('Ep 60');
  });

  it('aceita numeração absoluta no arquivo (S03E49)', () => {
    expect(splitMergedSeasonByFinales(apothecary, [24, 48], 3)[49].name).toBe('Ep 49');
  });

  it('recorta a T2 entre os dois finales', () => {
    const season2 = splitMergedSeasonByFinales(apothecary, [24, 48], 2);
    expect(season2[1].name).toBe('Ep 25');
    expect(season2[24].name).toBe('Ep 48');
    expect(season2[25]).toBeDefined(); // absoluto 25 também resolve
    expect(season2[49]).toBeUndefined();
  });

  it('ignora o finale no último episódio e devolve vazio para temporada inexistente', () => {
    // TMDB 95479: finales em 24, 47 e 59 (último) → 3 temporadas
    const jujutsu = mergedSeason(59);
    expect(splitMergedSeasonByFinales(jujutsu, [24, 47, 59], 3)[1].name).toBe('Ep 48');
    expect(splitMergedSeasonByFinales(jujutsu, [24, 47, 59], 4)).toEqual({});
  });

  it('sem marcadores não inventa temporadas', () => {
    expect(splitMergedSeasonByFinales(apothecary, [], 2)).toEqual({});
  });
});
