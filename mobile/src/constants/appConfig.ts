// ── Configuração do servidor VAULT ──────────────────────────────────────────────
// O app web era servido com URLs relativas; no nativo todas as chamadas usam este
// host como origem (equivalente ao location.host do web). Hoje a produção vive em
// nexus.cutwise.site — movie/proxymovie apenas redirecionam (301) para o nexus.
// Se os hosts de stream voltarem a servir diretamente, trocar para movie.cutwise.site
// reativa o roteamento pro/delux por medição de banda (lógica preservada).
export const APP_HOST = 'nexus.cutwise.site';
export const APP_ORIGIN = `https://${APP_HOST}`;

// Origem canônica usada nos links de aprovação de QR (mesma do NEXT_PUBLIC_APP_URL)
export const PUBLIC_APP_ORIGIN = 'https://nexus.cutwise.site';

export const WS_URL = `wss://${APP_HOST}/ws`;
