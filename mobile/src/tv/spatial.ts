// ── Núcleo espacial da navegação por controle remoto ────────────────────────────
// Porta fiel do algoritmo do useTvNavigation web (nearest-neighbor / Minkowski):
//   1. filtra candidatos que caem no frustum (cone) da direção pressionada;
//   2. calcula a Minkowski difference box entre candidato e referência;
//   3. mede o menor vetor da origem até essa box (distância real entre bordas);
//   4. escolhe o de menor vetor (+ leve peso no desalinhamento transversal).

export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export type Direction = 'left' | 'right' | 'up' | 'down';

const SUBPIXEL_TOLERANCE_PX = 2;

// gap 1D entre dois intervalos (0 se há sobreposição)
function gap1D(aMin: number, aMax: number, bMin: number, bMax: number): number {
  if (aMax < bMin) return bMin - aMax;
  if (bMax < aMin) return aMin - bMax;
  return 0;
}

// Pontuação espacial do candidato C relativo à referência R na direção dir.
// Retorna Infinity se fora do frustum; senão o comprimento do menor vetor da
// origem até a Minkowski difference box (distância real entre as bordas).
export function spatialScore(reference: Rect, candidate: Rect, direction: Direction): number {
  const minkowskiLeft = candidate.left - reference.right;
  const minkowskiRight = candidate.right - reference.left;
  const minkowskiTop = candidate.top - reference.bottom;
  const minkowskiBottom = candidate.bottom - reference.top;
  let primary: number;
  let cross: number;
  let crossSize: number;
  // Filtro direcional por CENTRO (robusto a sobreposição): comparar centros mantém
  // alvos parcialmente sobrepostos alcançáveis (ex.: header sobre a 1ª linha).
  const referenceCenterX = (reference.left + reference.right) / 2;
  const referenceCenterY = (reference.top + reference.bottom) / 2;
  const candidateCenterX = (candidate.left + candidate.right) / 2;
  const candidateCenterY = (candidate.top + candidate.bottom) / 2;
  if (direction === 'right') {
    if (candidateCenterX <= referenceCenterX + SUBPIXEL_TOLERANCE_PX) return Infinity;
    primary = Math.max(0, minkowskiLeft);
    cross = gap1D(reference.top, reference.bottom, candidate.top, candidate.bottom);
    crossSize = reference.bottom - reference.top;
  } else if (direction === 'left') {
    if (candidateCenterX >= referenceCenterX - SUBPIXEL_TOLERANCE_PX) return Infinity;
    primary = Math.max(0, -minkowskiRight);
    cross = gap1D(reference.top, reference.bottom, candidate.top, candidate.bottom);
    crossSize = reference.bottom - reference.top;
  } else if (direction === 'down') {
    if (candidateCenterY <= referenceCenterY + SUBPIXEL_TOLERANCE_PX) return Infinity;
    primary = Math.max(0, minkowskiTop);
    cross = gap1D(reference.left, reference.right, candidate.left, candidate.right);
    crossSize = reference.right - reference.left;
  } else {
    if (candidateCenterY >= referenceCenterY - SUBPIXEL_TOLERANCE_PX) return Infinity;
    primary = Math.max(0, -minkowskiBottom);
    cross = gap1D(reference.left, reference.right, candidate.left, candidate.right);
    crossSize = reference.right - reference.left;
  }
  // Frustum: cone que nasce na dimensão do elemento e abre ~45° na direção.
  if (cross > primary + crossSize + SUBPIXEL_TOLERANCE_PX) return Infinity;
  // Menor vetor origem→box + leve peso no desalinhamento (prefere itens alinhados).
  return Math.hypot(primary, cross) + cross;
}

export function pickBest<Candidate extends { rect: Rect }>(
  reference: Rect,
  candidates: Candidate[],
  direction: Direction,
): Candidate | null {
  let best: Candidate | null = null;
  let bestScore = Infinity;
  for (const candidate of candidates) {
    const candidateScore = spatialScore(reference, candidate.rect, direction);
    if (candidateScore < bestScore) {
      bestScore = candidateScore;
      best = candidate;
    }
  }
  return best;
}
