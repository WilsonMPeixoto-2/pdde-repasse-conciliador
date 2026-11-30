import { describe, expect, it } from 'vitest';
import { officialPublicRoute, classifySourceResponse, summarizePublicJson } from '../../backend/adapters/official-source-probe';

describe('diagnóstico de fontes públicas sem evidência financeira fictícia', () => {
  it('omite parâmetros, fragmentos, credenciais e identificadores numéricos da rota', () => {
    expect(officialPublicRoute('https://www.fnde.gov.br/api/school/33069247?cnpj=123&token=secret#foo')).toBe('https://www.fnde.gov.br/api/school/:id');
    expect(officialPublicRoute('https://user:pass@www.fnde.gov.br/api')).toBeNull();
    expect(officialPublicRoute('https://example.org/api')).toBeNull();
    expect(officialPublicRoute('http://www.fnde.gov.br/api')).toBeNull();
  });
  it('não transforma HTTP 200 em prova de cobertura financeira', () => {
    expect(classifySourceResponse(200, 'text/html', 'Tabela de repasses')).toBe('PAGE_REACHABLE');
    expect(classifySourceResponse(200, 'application/json', '[]')).toBe('STRUCTURED_REACHABLE');
    expect(classifySourceResponse(200, 'text/html', 'Confirme que você não é um robô')).toBe('ACCESS_RESTRICTED');
    expect(classifySourceResponse(403, 'text/html', '')).toBe('ACCESS_RESTRICTED');
    expect(classifySourceResponse(429, 'text/html', '')).toBe('RATE_LIMITED');
    expect(classifySourceResponse(503, 'text/html', '')).toBe('HTTP_ERROR');
  });
  it('registra esquema e cardinalidade de amostra sem persistir valores ou declarar ausência', () => {
    expect(summarizePublicJson([{ ano: 2026, cnpj: '123', valor: 123.45 }])).toEqual({ kind: 'array', count: 1, keys: ['ano', 'cnpj', 'valor'] });
    expect(summarizePublicJson([])).toEqual({ kind: 'array', count: 0, keys: [] });
    expect(summarizePublicJson({ data: [{ valor: 100 }], total: 8 })).toEqual({ kind: 'object', count: null, keys: ['data', 'total'] });
  });
});
