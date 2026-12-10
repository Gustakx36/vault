// Botão "Storage" (admin): link de uso único → o app faz login no SFTPGo pelo
// servidor e entrega a sessão já aberta na pasta Home > Vault.
export const STORAGE_CONSOLE_GATE_TOKEN_TTL_SECONDS = 60;
export const STORAGE_CONSOLE_GATE_PATH_PREFIX = '/storage-gate/';

export const SFTPGO_CONSOLE_CONFIG = {
  // URL pública do web client do SFTPGo. O login precisa passar pelo MESMO caminho do
  // navegador (nginx → SFTPGo): o SFTPGo amarra o JWT ao IP de origem que ele enxerga.
  // No compose, extra_hosts aponta nexus.cutwise.site para o host (nginx local).
  webBaseUrl: (process.env.SFTPGO_WEB_URL || 'https://nexus.cutwise.site/share').replace(/\/+$/, ''),
  username: process.env.SFTPGO_CONSOLE_USER || '',
  password: process.env.SFTPGO_CONSOLE_PASSWORD || '',
  startPath: process.env.SFTPGO_CONSOLE_START_PATH || '/', // / = Home
  loginTimeoutMs: 15000,
} as const;
