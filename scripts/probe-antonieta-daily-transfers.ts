import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, type Page } from 'playwright';
import { classifySourceResponse, officialPublicRoute, summarizePublicJson } from '../backend/adapters/official-source-probe';

const url = 'https://www.fnde.gov.br/plataforma-antonieta-de-barros/dados/tabela-de-repasses';
const output = 'artifacts/antonieta-daily';
const report: { status: string; stage: string; options: Record<string, string[]>; requests: unknown[]; columns: string[]; financialCoverage: string } = {
  status: 'INCONCLUSIVE', stage: 'launch', options: {}, requests: [], columns: [], financialCoverage: 'NOT_VERIFIED'
};
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block' });
await context.route('**/*', route => {
  const req = route.request();
  return officialPublicRoute(req.url()) && new URL(req.url()).hostname === 'www.fnde.gov.br' && ['GET','HEAD'].includes(req.method()) ? route.continue() : route.abort();
});
const page = await context.newPage();
const responses: Promise<void>[] = [];
let restricted = false;
page.on('response', response => {
  if ([401,403,429].includes(response.status()) && ['xhr','fetch','document'].includes(response.request().resourceType())) restricted = true;
  if (!['xhr','fetch'].includes(response.request().resourceType())) return;
  const route = officialPublicRoute(response.url());
  if (!route) return;
  responses.push((async () => {
    const type = response.headers()['content-type'] ?? '';
    let shape: unknown = null;
    if (type.includes('json') && response.ok()) {
      try { const bytes = await response.body(); if (bytes.length <= 2 * 1024 * 1024) shape = summarizePublicJson(JSON.parse(bytes.toString('utf8'))); } catch { /* not coverage */ }
    }
    report.requests.push({ route, status: response.status(), type, shape });
  })());
});
async function checkAccess(p: Page) {
  const text = await p.locator('body').innerText({ timeout: 5000 });
  if (restricted || classifySourceResponse(200, 'text/html', text.slice(0, 10000)) === 'ACCESS_RESTRICTED') throw new Error('ACCESS_RESTRICTED');
}
async function choose(label: string, names: RegExp[], filter?: string) {
  await checkAccess(page);
  const input = page.getByPlaceholder(label, { exact: true });
  await input.waitFor({ state: 'visible' });
  await input.click({ timeout: 8000 });
  if (filter && await input.isEditable()) await input.fill(filter);
  await page.waitForTimeout(1200);
  const candidates = await page.locator('[role=option], [role=listbox] label, [data-testid*=option], .br-item, .br-radio label').allTextContents();
  report.options[label] = [...new Set(candidates.map(s => s.trim()).filter(Boolean))].slice(0, 40);
  for (const name of names) {
    const option = page.getByText(name, { exact: true }).filter({ visible: true });
    if (await option.count() === 1) {
      await option.click({ timeout: 8000 });
      await page.waitForTimeout(800);
      await checkAccess(page);
      return;
    }
  }
  throw new Error('OPTION_NOT_UNIQUE_OR_AVAILABLE');
}
try {
  report.stage = 'open';
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);
  await checkAccess(page);
  const close = page.getByRole('button', { name: 'Fechar notificação' });
  if (await close.isVisible()) await close.click();
  report.stage = 'state';
  await choose('Selecione uma unidade federativa', [/^Rio de Janeiro$/i, /^RJ$/i, /^RJ - Rio de Janeiro$/i, /^Rio de Janeiro \(RJ\)$/i], 'Rio de Janeiro');
  report.stage = 'municipality';
  await choose('Selecione um município', [/^Rio de Janeiro$/i, /^RIO DE JANEIRO$/, /^3304557 - Rio de Janeiro$/i], 'Rio de Janeiro');
  report.stage = 'program';
  await choose('Selecione um programa', [/^PDDE$/i, /^Programa Dinheiro Direto na Escola$/i, /^Programa Dinheiro Direto na Escola \(PDDE\)$/i, /^PDDE - Programa Dinheiro Direto na Escola$/i], 'PDDE');
  report.stage = 'period';
  await choose('Selecione um período de data', [/^Últimos 30 dias$/i, /^Último mês$/i, /^Novembro de 2026$/i, /^Novembro\/2026$/i, /^11\/2026$/]);
  report.stage = 'search';
  await page.getByRole('button', { name: 'Buscar', exact: true }).click({ timeout: 8000 });
  await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => undefined);
  await checkAccess(page);
  report.columns = (await page.locator('table th, [role=columnheader]').allTextContents()).map(s => s.trim()).slice(0, 60);
  report.stage = 'result';
  report.status = 'QUERY_ATTEMPTED';
} catch (error) {
  report.status = error instanceof Error && error.message === 'ACCESS_RESTRICTED' ? 'ACCESS_RESTRICTED' : 'INCONCLUSIVE';
} finally {
  await Promise.allSettled(responses);
  await mkdir(output, { recursive: true });
  await writeFile(output + '/report.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report));
  await browser.close();
}
