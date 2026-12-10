// Resolve uma referência (relativa ou absoluta) contra uma URL base absoluta.
// O URL do React Native/Hermes NÃO implementa resolução relativa: new URL(rel, base)
// concatena texto cru (e ainda anexa '/' ao final de URLs absolutas), gerando
// endereços quebrados — era o motivo das legendas HLS do manifest nunca carregarem.
export function resolveUrl(reference: string, baseUrl: string): string {
  if (/^[a-z][a-z0-9+.-]*:/i.test(reference)) return reference; // já absoluta
  const scheme = baseUrl.match(/^[a-z][a-z0-9+.-]*:/i)?.[0] ?? 'https:';
  if (reference.startsWith('//')) return scheme + reference;

  const basePath = baseUrl.split(/[?#]/)[0]; // query da base não participa da resolução
  const origin = basePath.match(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i)?.[0] ?? '';
  let path = reference.startsWith('/')
    ? reference
    : basePath.slice(origin.length, basePath.lastIndexOf('/') + 1) + reference;
  if (!path.startsWith('/')) path = '/' + path;

  const segments: string[] = [];
  for (const segment of path.split('/')) {
    if (segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 1) segments.pop();
    } else {
      segments.push(segment);
    }
  }
  return origin + segments.join('/');
}
