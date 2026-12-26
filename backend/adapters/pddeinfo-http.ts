import { Buffer } from 'node:buffer';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';

const PDDEINFO_BASE_URL = 'https://www.fnde.gov.br/pddeinfo/pddeinfo/escola/consultar';

export interface BuildPddeInfoSchoolUrlOptions {
  fiscalYear: number;
  inep: string;
  administrationSphere?: number;
  uf?: string;
  municipalityFndeCode?: string;
}

export interface FetchPddeInfoSchoolHtmlOptions extends BuildPddeInfoSchoolUrlOptions {
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  now?: () => string;
  maxAttempts?: number;
  timeoutMs?: number;
  retryBackoffMs?: number;
  maxResponseBytes?: number;
  signal?: AbortSignal;
}

export interface PddeInfoHttpResult {
  html: string;
  /** Bytes exatos recebidos do endpoint, antes de qualquer decodificação. */
  rawBytes?: Buffer;
  sourceUrl: string;
  queriedAt: string;
  attempts: number;
  httpStatus: number;
  responseBytes: number;
}

function assertFiscalYear(value: number): void {
  if (!Number.isInteger(value) || value < 2000 || value > 2100) {
    throw new Error(`Exercício inválido para consulta PDDEInfo: ${value}.`);
  }
}

function assertInep(value: string): void {
  if (!/^\d{8}$/.test(value)) throw new Error(`INEP inválido para consulta PDDEInfo: ${value}.`);
}

export function buildPddeInfoSchoolUrl(options: BuildPddeInfoSchoolUrlOptions): string {
  assertFiscalYear(options.fiscalYear);
  assertInep(options.inep);
  const sphere = options.administrationSphere ?? 2;
  const uf = (options.uf ?? 'RJ').trim().toUpperCase();
  const municipality = options.municipalityFndeCode ?? '330455';
  if (!Number.isInteger(sphere) || sphere <= 0) throw new Error('Esfera administrativa inválida.');
  if (!/^[A-Z]{2}$/.test(uf)) throw new Error(`UF inválida para consulta PDDEInfo: ${uf}.`);
  if (!/^\d{6}$/.test(municipality)) {
    throw new Error(`Código FNDE do município inválido: ${municipality}.`);
  }

  // O layout GOV.BR publicado em 18/09/2026 passou a gerar as consultas
  // individuais por query string. O roteamento legado por segmentos continua
  // aceito pelo servidor, mas não é mais a forma canônica exposta pela UI.
  const url = new URL(PDDEINFO_BASE_URL);
  url.searchParams.set('ano', String(options.fiscalYear));
  url.searchParams.set('co_escola', options.inep);
  url.searchParams.set('cnpj', '');
  url.searchParams.set('consultar', 'Consultar');
  return url.toString();
}

function isTransientStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function abortableSleep(
  milliseconds: number,
  sleep: (duration: number) => Promise<void>,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (!signal) {
    await sleep(milliseconds);
    return;
  }
  signal.throwIfAborted();
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    await Promise.race([sleep(milliseconds), aborted]);
    signal.throwIfAborted();
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * O GOV.BR observado em 25/12/2026 mantém a moldura ISO-8859-1, mas entrega
 * o card dinâmico da escola em UTF-8. Só corrigimos o intervalo original do
 * card identificado, quando há marcador inequívoco e decodificação estrita
 * integral. O restante da página e os bytes recebidos ficam intactos.
 */
function decodeMixedGovbrSchoolCard(bytes: Buffer, latin1: string): string {
  if (!latin1.includes('govbr-school-card-body') || !latin1.includes('IdentificaÃ§Ã£o:')) {
    return latin1;
  }
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(latin1, { sourceCodeLocationInfo: true })];
  const decodedCards: Array<{ start: number; end: number; text: string }> = [];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if ('attrs' in node && node.attrs.some((attr) => (
      attr.name === 'class' && attr.value.split(/\s+/).includes('govbr-school-card-body')
    ))) {
      const location = node.sourceCodeLocation;
      if (location?.startTag && location.endTag) {
        const { startOffset: start, endOffset: end } = location;
        if (start >= 0 && end > start && end <= bytes.length
          && latin1.slice(start, end).includes('IdentificaÃ§Ã£o:')) {
          try {
            const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start, end));
            if (text.includes('Identificação:')) decodedCards.push({ start, end, text });
          } catch {
            // Card não integralmente UTF-8: preservar decodificação declarada.
          }
        }
      }
      continue;
    }
    if ('childNodes' in node) {
      for (const child of node.childNodes) pending.push(child);
    }
  }
  if (decodedCards.length === 0) return latin1;

  let cursor = 0;
  const pieces: string[] = [];
  for (const card of decodedCards.sort((left, right) => left.start - right.start)) {
    if (card.start < cursor) return latin1; // Intervalos sobrepostos: não inferir.
    pieces.push(latin1.slice(cursor, card.start), card.text);
    cursor = card.end;
  }
  pieces.push(latin1.slice(cursor));
  return pieces.join('');
}

function decodeHtml(bytes: Buffer, contentType: string | null): string {
  const charset = contentType?.match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1]?.toLowerCase();
  if (charset === 'utf-8' || charset === 'utf8') return bytes.toString('utf8');
  // O PDDEInfo legado normalmente entrega ISO-8859-1. O tratamento misto
  // é restrito ao card GOV.BR com prova literal do marcador de identificação.
  return decodeMixedGovbrSchoolCard(bytes, bytes.toString('latin1'));
}

class PddeInfoResponseTooLargeError extends Error {}

function responseTooLarge(maxResponseBytes: number): PddeInfoResponseTooLargeError {
  return new PddeInfoResponseTooLargeError(
    `Resposta do PDDEInfo excede o limite de ${maxResponseBytes} bytes.`,
  );
}

async function readResponseBytes(response: Response, maxResponseBytes: number): Promise<Buffer> {
  const contentLength = response.headers.get('content-length');
  if (contentLength && /^\d+$/.test(contentLength)) {
    const declaredBytes = Number(contentLength);
    if (!Number.isSafeInteger(declaredBytes) || declaredBytes > maxResponseBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw responseTooLarge(maxResponseBytes);
    }
  }

  if (!response.body) {
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.byteLength > maxResponseBytes) throw responseTooLarge(maxResponseBytes);
    return bytes;
  }

  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxResponseBytes) throw responseTooLarge(maxResponseBytes);
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } catch (cause) {
    await reader.cancel().catch(() => undefined);
    throw cause;
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, totalBytes);
}

export async function fetchPddeInfoSchoolHtml(
  options: FetchPddeInfoSchoolHtmlOptions,
): Promise<PddeInfoHttpResult> {
  const sourceUrl = buildPddeInfoSchoolUrl(options);
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => new Date().toISOString());
  const maxAttempts = options.maxAttempts ?? 4;
  const timeoutMs = options.timeoutMs ?? 25_000;
  const retryBackoffMs = options.retryBackoffMs ?? 750;
  const maxResponseBytes = options.maxResponseBytes ?? 10_000_000;
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > 10) {
    throw new Error(`Número de tentativas inválido: ${maxAttempts}.`);
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new Error('Timeout do PDDEInfo deve ser positivo.');
  if (!Number.isFinite(retryBackoffMs) || retryBackoffMs < 0) {
    throw new Error('Backoff do PDDEInfo não pode ser negativo.');
  }
  if (!Number.isInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > 50_000_000) {
    throw new Error('Limite da resposta PDDEInfo deve estar entre 1 e 50000000 bytes.');
  }

  let lastError: Error | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    options.signal?.throwIfAborted();
    try {
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const requestSignal = options.signal
        ? AbortSignal.any([options.signal, timeoutSignal])
        : timeoutSignal;
      const response = await fetchImpl(sourceUrl, {
        method: 'GET',
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; 4CRE-PDDEInfo-Collector/0.6)',
          Accept: 'text/html,application/xhtml+xml',
          'Accept-Language': 'pt-BR,pt;q=0.9',
          'Cache-Control': 'no-cache, no-store, max-age=0',
          Pragma: 'no-cache',
        },
        signal: requestSignal,
      });
      options.signal?.throwIfAborted();

      if (!response.ok) {
        const error = new Error(`PDDEInfo retornou HTTP ${response.status} para o INEP ${options.inep}.`);
        if (!isTransientStatus(response.status) || attempt === maxAttempts) throw error;
        lastError = error;
        await response.body?.cancel().catch(() => undefined);
        await abortableSleep(retryBackoffMs * attempt, sleep, options.signal);
        continue;
      }

      const bytes = await readResponseBytes(response, maxResponseBytes);
      options.signal?.throwIfAborted();
      const html = decodeHtml(bytes, response.headers.get('content-type'));
      if (!html.trim()) throw new Error(`PDDEInfo retornou resposta vazia para o INEP ${options.inep}.`);
      return {
        html,
        rawBytes: bytes,
        sourceUrl,
        queriedAt: now(),
        attempts: attempt,
        httpStatus: response.status,
        responseBytes: bytes.byteLength,
      };
    } catch (cause) {
      options.signal?.throwIfAborted();
      const error = cause instanceof Error ? cause : new Error(String(cause));
      if (error instanceof PddeInfoResponseTooLargeError) throw error;
      const definitiveHttpError = /HTTP \d{3}/.test(error.message)
        && !/HTTP (408|425|429|5\d\d)/.test(error.message);
      if (definitiveHttpError || attempt === maxAttempts) throw error;
      lastError = error;
      await abortableSleep(retryBackoffMs * attempt, sleep, options.signal);
    }
  }

  throw lastError ?? new Error(`Consulta PDDEInfo não concluída para o INEP ${options.inep}.`);
}
