import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';

describe('roteamento SPA na Vercel', () => {
  test('reescreve somente rotas do frontend para index.html e preserva /api', () => {
    const config = JSON.parse(readFileSync('vercel.json', 'utf8')) as {
      rewrites?: Array<{ source: string; destination: string }>;
    };
    const rewrites = config.rewrites ?? [];

    expect(rewrites).toEqual(expect.arrayContaining([
      { source: '/unidades', destination: '/index.html' },
      { source: '/unidades/:path*', destination: '/index.html' },
      { source: '/repasses', destination: '/index.html' },
      { source: '/pdde-basico', destination: '/index.html' },
      { source: '/saldos', destination: '/index.html' },
      { source: '/indicadores/:path*', destination: '/index.html' },
    ]));
    // Every explicitly declared application route must also work as a
    // direct browser entry or reload, not only via client-side links.
    const app = readFileSync('src/product/App.tsx', 'utf8');
    const paths = [...app.matchAll(/<Route\s+path="([^"]+)"/g)].map((m)=>m[1]).filter((path)=>path!=='/'&&path!=='*');
    expect(paths.length).toBeGreaterThanOrEqual(12);
    for(const path of paths) {
      const source=path.replace(/:[^/]+/g,':path*');
      expect(rewrites, 'Rota direta sem rewrite: '+path).toContainEqual({source,destination:'/index.html'});
    }
    expect(rewrites.some((item) => item.source.includes('api')||item.source.startsWith('/data')||item.source.startsWith('/assets'))).toBe(false);
    expect(rewrites.some((item) => item.source === '/(.*)')).toBe(false);
  });
});
