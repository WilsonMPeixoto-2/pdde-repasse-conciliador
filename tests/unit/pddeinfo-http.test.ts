import { describe, expect, test, vi } from 'vitest';

const subjectUrl = new URL('../../backend/adapters/pddeinfo-http.ts', import.meta.url).href;

async function loadSubject(): Promise<Record<string, unknown> | null> {
  try {
    return await import(/* @vite-ignore */ subjectUrl) as Record<string, unknown>;
  } catch {
    return null;
  }
}

describe('cliente HTTP do PDDEInfo', () => {
  test('monta a rota pública individual da 4ª CRE de forma determinística', async () => {
    const subject = await loadSubject();
    expect(subject, 'o cliente HTTP do PDDEInfo ainda não foi implementado').not.toBeNull();
    if (!subject) return;
    expect(subject.buildPddeInfoSchoolUrl).toBeTypeOf('function');

    const url = (subject.buildPddeInfoSchoolUrl as (options: Record<string, unknown>) => string)({
      fiscalYear: 2026,
      inep: '33069247',
    });

    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe('https://www.fnde.gov.br/pddeinfo/pddeinfo/escola/consultar');
    expect(parsed.searchParams.get('ano')).toBe('2026');
    expect(parsed.searchParams.get('co_escola')).toBe('33069247');
    expect(parsed.searchParams.get('cnpj')).toBe('');
    expect(parsed.searchParams.get('consultar')).toBe('Consultar');
  });

  test('repete falhas transitórias e preserva os bytes recebidos na resposta bem-sucedida', async () => {
    const subject = await loadSubject();
    expect(subject, 'o cliente HTTP do PDDEInfo ainda não foi implementado').not.toBeNull();
    if (!subject) return;
    expect(subject.fetchPddeInfoSchoolHtml).toBeTypeOf('function');

    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('indisponível', { status: 503 }))
      .mockResolvedValueOnce(new Response('ocupado', { status: 429 }))
      .mockResolvedValueOnce(new Response('<html>ok</html>', {
        status: 200,
        headers: { 'content-type': 'text/html; charset=UTF-8' },
      }));
    const sleep = vi.fn().mockResolvedValue(undefined);

    const result = await (subject.fetchPddeInfoSchoolHtml as (
      options: Record<string, unknown>,
    ) => Promise<Record<string, unknown>>)({
      fiscalYear: 2026,
      inep: '33069247',
      fetchImpl,
      sleep,
      now: () => '2026-08-12T22:50:00-03:00',
      maxAttempts: 3,
      timeoutMs: 5_000,
    });

    expect(result).toMatchObject({
      html: '<html>ok</html>',
      attempts: 3,
      queriedAt: '2026-08-12T22:50:00-03:00',
      sourceUrl: expect.stringContaining('co_escola=33069247'),
    });
    expect(result.rawBytes).toEqual(Buffer.from('<html>ok</html>', 'utf8'));
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
  });

  test('não mascara erro HTTP definitivo como indisponibilidade transitória', async () => {
    const subject = await loadSubject();
    expect(subject, 'o cliente HTTP do PDDEInfo ainda não foi implementado').not.toBeNull();
    if (!subject) return;

    const fetchImpl = vi.fn().mockResolvedValue(new Response('não encontrado', { status: 404 }));
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect((subject.fetchPddeInfoSchoolHtml as (
      options: Record<string, unknown>,
    ) => Promise<unknown>)({
      fiscalYear: 2026,
      inep: '33069247',
      fetchImpl,
      sleep,
      maxAttempts: 3,
    })).rejects.toThrow(/404/);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test('interrompe sem retry quando o corpo excede o limite real de bytes', async () => {
    const subject = await loadSubject();
    expect(subject, 'o cliente HTTP do PDDEInfo ainda não foi implementado').not.toBeNull();
    if (!subject) return;

    const fetchImpl = vi.fn().mockResolvedValue(new Response(new Uint8Array(101).fill(120), {
      status: 200,
      headers: { 'content-type': 'text/html; charset=UTF-8' },
    }));
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect((subject.fetchPddeInfoSchoolHtml as (
      options: Record<string, unknown>,
    ) => Promise<unknown>)({
      fiscalYear: 2026,
      inep: '33069247',
      fetchImpl,
      sleep,
      maxAttempts: 3,
      maxResponseBytes: 100,
    })).rejects.toThrow(/resposta.*excede.*100 bytes/i);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });

  test('propaga cancelamento externo sem transformar perda de lease em retry', async () => {
    const subject = await loadSubject();
    expect(subject, 'o cliente HTTP do PDDEInfo ainda não foi implementado').not.toBeNull();
    if (!subject) return;

    const cancellation = new AbortController();
    const leaseLoss = new Error('lease institucional perdido');
    const fetchImpl = vi.fn(async () => {
      cancellation.abort(leaseLoss);
      return new Response('<html>resposta tardia</html>', { status: 200 });
    });
    const sleep = vi.fn().mockResolvedValue(undefined);

    await expect((subject.fetchPddeInfoSchoolHtml as (
      options: Record<string, unknown>,
    ) => Promise<unknown>)({
      fiscalYear: 2026,
      inep: '33069247',
      fetchImpl,
      sleep,
      signal: cancellation.signal,
      maxAttempts: 4,
    })).rejects.toBe(leaseLoss);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
  });
});

describe('charset misto GOV.BR (dezembro de 2026)', () => {
  const shell = '<html><body>Educação';
  const card = '<div class="govbr-school-card-body"><strong>Identificação:</strong> São João</div>';
  const tail = 'Município</body></html>';
  async function read(bytes: Buffer, charset = 'ISO-8859-1') {
    const { fetchPddeInfoSchoolHtml } = await import('../../backend/adapters/pddeinfo-http');
    return fetchPddeInfoSchoolHtml({
      fiscalYear: 2026, inep: '33069247',
      fetchImpl: async () => new Response(new Uint8Array(bytes), {
        headers: { 'content-type': 'text/html; charset=' + charset },
      }),
    });
  }
  test('decodifica apenas o card UTF-8 e preserva a moldura e os bytes', async () => {
    const bytes = Buffer.concat([Buffer.from(shell,'latin1'), Buffer.from(card,'utf8'), Buffer.from(tail,'latin1')]);
    const result = await read(bytes);
    expect(result.html).toBe(shell + card + tail);
    expect(result.rawBytes).toEqual(bytes);
    expect(result.responseBytes).toBe(bytes.length);
  });
  test('não transforma card ISO-8859-1 válido ou card com UTF-8 declarado', async () => {
    for (const charset of ['latin1', 'utf8'] as const) {
      const bytes = Buffer.from(shell + card + tail, charset);
      expect((await read(bytes, charset)).html).toBe(shell + card + tail);
    }
  });
  test('não altera um card com mistura interna de bytes inválidos em UTF-8', async () => {
    const bytes = Buffer.concat([Buffer.from(shell,'latin1'), Buffer.from(card.replace('</div>', ''),'utf8'), Buffer.from('é</div>' + tail,'latin1')]);
    expect((await read(bytes)).html).toBe(bytes.toString('latin1'));
  });
});
