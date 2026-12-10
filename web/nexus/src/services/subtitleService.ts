import path from 'path';

// .vtt: serve como está; .srt: converte (header + vírgula→ponto no timestamp)
export function convertSubtitleToWebVtt(rawContent: string, filePath: string): string {
  if (path.extname(filePath).toLowerCase() === '.vtt') return rawContent;
  return (
    'WEBVTT\n\n' +
    rawContent
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')
  );
}
