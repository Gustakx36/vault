// ── Identidade visual VAULT (portada de app/globals.css :root) ─────────────────
export const COLORS = {
  bg: '#0a0a0a',
  surface: '#111111',
  surface2: '#1a1a1a',
  border: '#222222',
  accent: '#e8c84a',
  accent2: '#c4a832',
  text: '#f0f0f0',
  muted: '#666666',
  red: '#e84a4a',
  green: '#4ae87a',
  blue: '#4a9ae8',
} as const;

export const FONTS = {
  // Arquivos em android/app/src/main/assets/fonts
  bebas: 'BebasNeue-Regular',
  regular: 'DMSans-Regular',
  medium: 'DMSans-Medium',
  bold: 'DMSans-Bold',
} as const;

// 1rem do CSS original = 16px/dp
export const rem = (value: number): number => Math.round(value * 16 * 100) / 100;

// Porcentagem tipada para estilos ('42.5%' com o tipo `${number}%` que o RN exige)
export const pct = (value: number): `${number}%` => `${Math.round(value * 10) / 10}%`;
