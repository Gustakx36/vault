// Raiz do storage de arquivos do app (posters, stills) — bind-mount da pasta
// Home > Vault do SFTPGo (/mnt/storagebox/sftpgo/gustavo/Vault no host). Os filmes NÃO
// ficam aqui: continuam no MEDIA_ROOT.
export const STORAGE_ROOT = process.env.STORAGE_ROOT || '/vault-storage';

// "Buckets" = subpastas de STORAGE_ROOT
export const POSTERS_BUCKET = 'posters';
export const FILES_BUCKET = 'files';

export const POSTER_OBJECT_SUFFIX = '-imagem.img';
export const BACKDROP_OBJECT_SUFFIX = '-backdrop.img';
export const STILL_OBJECT_PREFIX = 'stills/';
export const STILL_OBJECT_SUFFIX = '-still.img';
