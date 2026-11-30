import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { load } from 'cheerio';
import { classifySourceResponse, officialPublicRoute, summarizePublicJson } from '../backend/adapters/official-source-probe';

const sources = [
  ['pddeinfo-home', 'https://webservice.fnde.gov.br/pddeinfo/'],
  ['pddeinfo-school', 'https://webservice.fnde.gov.br/pddeinfo/pddeinfo/escola/consultar'],
  ['pddeinfo-attendance', 'https://webservice.fnde.gov.br/pddeinfo/situacaoatendimentoentidade/situacaoatendimentoentidade/situacaoatendimentoentidade'],
  ['pddeinfo-balance', 'https://webservice.fnde.gov.br/pddeinfo/consultasaldoentidade/consultasaldoentidade/consultasaldoentidade'],
  ['antonieta-transfers', 'https://www.fnde.gov.br/plataforma-antonieta-de-barros/dados/tabela-de-repasses'],
  ['cgu-recipients', 'https://portaldatransparencia.gov.br/download-de-dados/despesas-favorecidos'],
  ['cgu-transfers', 'https://portaldatransparencia.gov.br/download-de-dados/transferencias'],
  ['cgu-openapi', 'https://api.portaldatransparencia.gov.br/v3/api-docs'],
  ['fnde-open-data', 'https://www.gov.br/fnde/pt-br/acesso-a-informacao/dados-abertos'],
  ['fnde-panels', 'https://www.gov.br/fnde/pt-br/acesso-a-informacao/acoes-e-programas/programas/pdde/monitore-o-pdde-1'],
  ['sigef-webservice', 'https://www.fnde.gov.br/webservices/sigef/'],
  ['sigpc-agil-scope', 'https://www.gov.br/fnde/pt-br/assuntos/sistemas/sigpc-agil/sigpc-agil'],
  ['transferegov-catalog', 'https://api-publica.transferegov.gestao.gov.br/'],
] as const;

const MAX_BYTES = 2 * 1024 * 1024;
async function boundedBody(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_BYTES) throw new Error('BODY_LIMIT');
      chunks.push(next.value);
    }
    return Buffer.concat(chunks);
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function version(text: string) {
  return text.match(/vers[aã]o\s*:?\s*(\d{2}\.\d{2}\.\d{4}#[a-f0-9]+)/i)?.[1] ?? null;
}

async function probeHttp(url: string) {
  const start = Date.now();
  try {
    const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(30000), headers: { accept: 'text/html,application/json;q=0.9,*/*;q=0.1' } });
    const contentType = response.headers.get('content-type') ?? '';
    const bytes = await boundedBody(response);
    const charset = /iso-8859-1|windows-1252/i.test(contentType) ? 'windows-1252' : 'utf-8';
    const body = new TextDecoder(charset).decode(bytes);
    const $ = load(body);
    const plain = $('body').text();
    const status = classifySourceResponse(response.status, contentType, plain.slice(0, 10000));
    const shape = status === 'STRUCTURED_REACHABLE' ? summarizePublicJson(JSON.parse(body)) : null;
    return { status, httpStatus: response.status, contentType, elapsedMs: Date.now() - start,
      bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      title: $('title').text().trim().slice(0, 200), version: version(plain), shape,
      redirect: response.headers.get('location') ? officialPublicRoute(new URL(response.headers.get('location')!, url).href) : null };
  } catch (error) {
    return { status: 'INCONCLUSIVE', elapsedMs: Date.now() - start, reason: error instanceof Error ? error.name : 'UNKNOWN' };
  }
}

async function main() {
  const output = 'artifacts/official-source-probes';
  await mkdir(output, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  const results: unknown[] = [];
  try {
    for (const [id, url] of sources) {
      const http = await probeHttp(url);
      let rendered: unknown = null;
      // Never use another acquisition route to evade an explicit restriction or rate limit.
      if (id !== 'cgu-openapi' && !['ACCESS_RESTRICTED','RATE_LIMITED'].includes(http.status)) {
        const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
        try {
          await context.route('**/*', route => {
            const request = route.request();
            const allowed = officialPublicRoute(request.url()) !== null;
            return allowed && ['GET', 'HEAD'].includes(request.method()) ? route.continue() : route.abort();
          });
          const page = await context.newPage();
          const observed = new Map<string, { route: string; status: number; type: string }>();
          page.on('response', response => {
            const request = response.request();
            if (!['xhr','fetch'].includes(request.resourceType())) return;
            const path = officialPublicRoute(response.url());
            if (!path || observed.size >= 100) return;
            observed.set(path, { route: path, status: response.status(), type: response.headers()['content-type'] ?? '' });
          });
          const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
          await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
          const text = await page.locator('body').innerText({ timeout: 5000 }).catch(() => '');
          const state = classifySourceResponse(response?.status() ?? 0, response?.headers()['content-type'] ?? '', text.slice(0,10000));
          const restricted = state === 'ACCESS_RESTRICTED' || state === 'RATE_LIMITED';
          rendered = { status: state, route: officialPublicRoute(page.url()), title: (await page.title()).slice(0,200),
            version: version(text), controls: restricted ? [] : await page.locator('input[placeholder],select,button[aria-label]').evaluateAll(nodes =>
              nodes.slice(0,80).map(n => ({ tag: n.tagName, label: (n.getAttribute('placeholder') ?? n.getAttribute('aria-label') ?? '').slice(0,100), disabled: n.hasAttribute('disabled') }))),
            requests: [...observed.values()] };
        } catch (error) {
          rendered = { status: 'INCONCLUSIVE', reason: error instanceof Error ? error.name : 'UNKNOWN' };
        } finally { await context.close(); }
      }
      const entry = { id, url, checkedAt: new Date().toISOString(), http, rendered, financialCoverage: 'NOT_VERIFIED' };
      results.push(entry);
      console.log(JSON.stringify(entry));
      await writeFile(output + '/catalog.json', JSON.stringify({ results }, null, 2) + '\n');
    }
  } finally { await browser.close(); }
}
await main();
