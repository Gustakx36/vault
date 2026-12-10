export const VIDEO_EXTENSIONS = new Set(['.mp4', '.mkv', '.avi', '.mov', '.m4v']);

export const VIDEO_MIME_BY_EXTENSION: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mov': 'video/quicktime',
  '.m4v': 'video/mp4',
};

export const DEFAULT_VIDEO_MIME = 'video/mp4';

export const HLS_MIME_BY_EXTENSION: Record<string, string> = {
  '.ts': 'video/mp2t',
  '.m4s': 'video/iso.segment',
  '.mp4': 'video/mp4',
  '.aac': 'audio/aac',
  '.vtt': 'text/vtt',
};

export const HLS_DEFAULT_MIME = 'application/octet-stream';
export const HLS_MASTER_FILENAME = 'master.m3u8';
export const HLS_ROOT_FOLDER = 'HLS';

// Caixa de entrada do pipeline (fora da biblioteca): MEDIA_ROOT/NotRead/{HLS|mp4}/<Categoria>/<Nome>
//  NotRead/HLS/<Cat>/<Nome> ⇄ MEDIA_ROOT/HLS/<Cat>/<Nome>
//  NotRead/mp4/<Cat>/<Nome> ⇄ MEDIA_ROOT/<Cat>/<Nome>
export const INBOX_ROOT_FOLDER = 'NotRead';
export const INBOX_MP4_FOLDER = 'mp4';

// Padrão de pasta-de-episódio HLS/solta: "Nome da Série - S01E02"
export const EPISODE_FOLDER_PATTERN = /\s*[–\-—]\s*S\d{1,2}E\d{1,3}\s*$/i;
export const HLS_EPISODE_DIR_PATTERN = /-\s*S\d+E\d+/i;
