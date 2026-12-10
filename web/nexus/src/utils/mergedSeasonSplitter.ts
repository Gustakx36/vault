import type { SeasonEpisodeDetailsMap } from '@/types/metadata';

// Alguns títulos (comum em anime) vêm no TMDB com todas as temporadas mescladas na "Temporada 1",
// numeradas de forma absoluta, e só um marcador episode_type="finale" indicando onde cada temporada termina.
// Divide essa temporada mesclada e devolve a fatia da temporada pedida, chaveada pelo número relativo
// (1, 2, 3...). Também expõe o número absoluto (ex.: S03E49) quando não colide com um número relativo.
// Retorna {} quando não há marcadores suficientes para chegar à temporada pedida.
export function splitMergedSeasonByFinales(
  mergedSeasonMap: SeasonEpisodeDetailsMap,
  finaleEpisodeNumbers: number[],
  targetSeasonNumber: number,
): SeasonEpisodeDetailsMap {
  const absoluteNumbers = Object.keys(mergedSeasonMap)
    .map(Number)
    .sort((a, b) => a - b);
  if (!absoluteNumbers.length || targetSeasonNumber < 1) return {};

  const lastAbsoluteNumber = absoluteNumbers[absoluteNumbers.length - 1];
  const boundaries = [...new Set(finaleEpisodeNumbers)]
    .filter((episodeNumber) => episodeNumber < lastAbsoluteNumber)
    .sort((a, b) => a - b);
  if (targetSeasonNumber > boundaries.length + 1) return {};

  const segmentStart = targetSeasonNumber === 1 ? 0 : boundaries[targetSeasonNumber - 2];
  const segmentEnd = targetSeasonNumber <= boundaries.length ? boundaries[targetSeasonNumber - 1] : Infinity;

  const seasonMap: SeasonEpisodeDetailsMap = {};
  const segmentNumbers = absoluteNumbers.filter((episodeNumber) => episodeNumber > segmentStart && episodeNumber <= segmentEnd);
  for (const absoluteNumber of segmentNumbers) seasonMap[absoluteNumber - segmentStart] = mergedSeasonMap[absoluteNumber];
  for (const absoluteNumber of segmentNumbers) {
    if (!seasonMap[absoluteNumber]) seasonMap[absoluteNumber] = mergedSeasonMap[absoluteNumber];
  }
  return seasonMap;
}
