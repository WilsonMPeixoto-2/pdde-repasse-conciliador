export type SourceResponseStatus =
  | 'PAGE_REACHABLE' | 'STRUCTURED_REACHABLE' | 'OTHER_REACHABLE'
  | 'REDIRECT' | 'ACCESS_RESTRICTED' | 'RATE_LIMITED' | 'HTTP_ERROR';

const OFFICIAL_DOMAINS = ['fnde.gov.br', 'gov.br', 'portaldatransparencia.gov.br'];

export function officialPublicRoute(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return null;
    if (!OFFICIAL_DOMAINS.some(domain => url.hostname === domain || url.hostname.endsWith('.' + domain))) return null;
    const pathname = url.pathname.split('/').map(segment => {
      const decoded = decodeURIComponent(segment);
      return /\d{7,}/.test(decoded) || decoded.length > 80 || !/^[\w.~-]*$/.test(decoded) ? ':id' : segment;
    }).join('/');
    return url.origin + pathname;
  } catch {
    return null;
  }
}

export function classifySourceResponse(status: number, contentType: string, preview: string): SourceResponseStatus {
  const plain = preview.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (status === 429) return 'RATE_LIMITED';
  if (status === 401 || status === 403 || /confirme que voce nao e um robo|verificacao de seguranca|captcha required|access denied/.test(plain)) return 'ACCESS_RESTRICTED';
  if (status >= 300 && status < 400) return 'REDIRECT';
  if (status < 200 || status >= 300) return 'HTTP_ERROR';
  if (/json/i.test(contentType)) return 'STRUCTURED_REACHABLE';
  if (/html/i.test(contentType)) return 'PAGE_REACHABLE';
  return 'OTHER_REACHABLE';
}

function safeKeys(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  return Object.keys(value).filter(key => /^[a-zA-Z_][a-zA-Z_0-9 -]{0,63}$/.test(key) && !/\d{7,}/.test(key)).slice(0, 50);
}

/** Returns shape only. Neither count nor status asserts full coverage. */
export function summarizePublicJson(value: unknown): { kind: 'array' | 'object' | 'primitive'; count: number | null; keys: string[] } {
  if (Array.isArray(value)) return { kind: 'array', count: value.length, keys: [...new Set(value.slice(0, 10).flatMap(safeKeys))].sort().slice(0, 50) };
  if (value && typeof value === 'object') return { kind: 'object', count: null, keys: safeKeys(value).sort() };
  return { kind: 'primitive', count: null, keys: [] };
}
