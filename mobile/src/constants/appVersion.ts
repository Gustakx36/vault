// ── Versão do app ───────────────────────────────────────────────────────────────
// Fonte ÚNICA: "version" do package.json — o build.gradle deriva versionName/
// versionCode do mesmo campo, então JS e APK nunca divergem. O auto-update
// compara esta versão com a publicada na loja (app.cutwise.site/vault).
import packageJson from '../../package.json';

export const APP_VERSION: string = packageJson.version;

// Compara versões "1.2" / "1.3.4" numericamente por segmento.
// Retorna >0 se a > b, <0 se a < b, 0 se iguais.
export function compareVersions(a: string, b: string): number {
  const partsA = a.split('.').map((part) => parseInt(part, 10) || 0);
  const partsB = b.split('.').map((part) => parseInt(part, 10) || 0);
  const length = Math.max(partsA.length, partsB.length);
  for (let index = 0; index < length; index++) {
    const delta = (partsA[index] || 0) - (partsB[index] || 0);
    if (delta !== 0) return delta;
  }
  return 0;
}
