import { Buffer } from 'node:buffer';
import { parse, type DefaultTreeAdapterTypes } from 'parse5';
import { loadHtml } from './html-query';
import { isAttendanceOrderHeader } from './pddeinfo-public-report-normalizer';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import {
  AcquisitionUnavailableError,
  acquireWithFallback,
  type AcquisitionStrategy,
} from '../application/source-acquisition-route';
import type { HumanInterventionHandler } from './browser-assisted-source';

export type PddeInfoPublicReportKind =
  | 'ATTENDANCE'
  | 'ACCOUNTING'
  | 'BALANCE'
  | 'ACCOUNT_OPENING'
  | 'REGISTRATION'
  | 'SUSPENSION';

const yearSchoolFilterSchema = z.object({
  fiscalYear: z.literal(2026),
  inep: z.string().regex(/^\d{8}$/),
  uf: z.string().regex(/^[A-Z]{2}$/).default('RJ'),
  administrationSphere: z.number().int().min(1).max(3).default(2),
  programCode: z.string().min(1).max(8).optional(),
});

const attendanceFilterSchema = yearSchoolFilterSchema.extend({ kind: z.literal('ATTENDANCE') }).strict();
const accountingFilterSchema = yearSchoolFilterSchema.extend({ kind: z.literal('ACCOUNTING') }).strict();
const accountOpeningFilterSchema = yearSchoolFilterSchema.extend({ kind: z.literal('ACCOUNT_OPENING') }).strict();
const registrationFilterSchema = yearSchoolFilterSchema.extend({ kind: z.literal('REGISTRATION') }).strict();
const suspensionFilterSchema = yearSchoolFilterSchema.extend({ kind: z.literal('SUSPENSION') }).strict();
const balanceFilterSchema = z.object({
  kind: z.literal('BALANCE'),
  month: z.string().regex(/^(0[1-9]|1[0-2])-2026$/),
  cnpj: z.string().regex(/^\d{14}$/),
  uf: z.string().regex(/^[A-Z]{2}$/).default('RJ'),
  administrationSphere: z.number().int().min(1).max(3).default(2),
  programCode: z.string().min(1).max(8).optional(),
}).strict();

const reportFilterSchema = z.discriminatedUnion('kind', [
  attendanceFilterSchema,
  accountingFilterSchema,
  balanceFilterSchema,
  accountOpeningFilterSchema,
  registrationFilterSchema,
  suspensionFilterSchema,
]);

export type PddeInfoPublicReportFilter = z.input<typeof reportFilterSchema>;

const BASE_URLS: Record<PddeInfoPublicReportKind, string> = {
  ATTENDANCE: 'https://webservice.fnde.gov.br/pddeinfo/situacaoatendimentoentidade/situacaoatendimentoentidade/situacaoatendimentoentidade',
  ACCOUNTING: 'https://webservice.fnde.gov.br/pddeinfo/situacaoprestacaoconta/situacaoprestacaoconta/situacaoprestacaoconta',
  BALANCE: 'https://webservice.fnde.gov.br/pddeinfo/consultasaldoentidade/consultasaldoentidade/consultasaldoentidade',
  ACCOUNT_OPENING: 'https://webservice.fnde.gov.br/pddeinfo/staberturacontaentidade/staberturacontaentidade/staberturacontaentidade',
  REGISTRATION: 'https://webservice.fnde.gov.br/pddeinfo/situacaocadastroentidade/situacaocadastroentidade/situacaocadastroentidade',
  SUSPENSION: 'https://webservice.fnde.gov.br/pddeinfo/relatoriosuspensao/relatoriosuspensao/relatoriosuspensao',
};

export class PddeInfoPublicReportSourceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PddeInfoPublicReportSourceError';
  }
}

export interface ParsedPddeInfoPublicReport {
  kind: PddeInfoPublicReportKind;
  headers: string[];
  rows: Array<Record<string, string>>;
}

export interface FetchPddeInfoPublicReportOptions {
  filter: PddeInfoPublicReportFilter;
  fetchImpl?: typeof fetch;
  now?: () => string;
  timeoutMs?: number;
  browserFallback?: boolean;
  interactiveBrowser?: boolean;
  onIntervention?: HumanInterventionHandler;
  signal?: AbortSignal;
}

export interface PddeInfoPublicReportResult extends ParsedPddeInfoPublicReport {
  via: 'HTTP' | 'BROWSER_ASSISTED';
  sourceUrl: string;
  queriedAt: string;
  html: string;
  rawBytes: Buffer;
  httpStatus: number | null;
  responseBytes: number;
  coverageThrough: string | null;
  artifactKind?: 'RAW_HTML' | 'RAW_FILE';
  mediaType?: string;
  fileExtension?: 'html' | 'xlsx';
}

export interface DiscoverPddeInfoBalanceMonthsOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface FetchPddeInfoBulkAttendanceOptions {
  fiscalYear: 2026;
  uf?: string;
  administrationSphere?: number;
  municipalityFndeCode?: string;
  programCode?: string;
  fetchImpl?: typeof fetch;
  now?: () => string;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface PddeInfoPlatformVersion {
  version: string;
  releasedOn: string;
  revision: string;
}

export function parsePddeInfoPlatformVersion(html: string): PddeInfoPlatformVersion | null {
  const match = html.match(/PDDE\s*Info\s+(\d{2}\.\d{2}\.\d{4})#([0-9a-f]+)/i);
  if (!match) return null;
  return {
    version: `${match[1]}#${match[2]}`,
    releasedOn: match[1],
    revision: match[2],
  };
}

export function buildPddeInfoMunicipalitiesApiUrl(uf: string): string {
  const normalized = uf.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(normalized)) throw new Error(`UF inválida para API de municípios PDDEInfo: ${uf}.`);
  const url = new URL('https://webservice.fnde.gov.br/pddeinfo/pddeinfo/corp/get-municipio');
  url.searchParams.set('sg_uf', normalized);
  return url.toString();
}

export function buildPddeInfoDestinationsApiUrl(input: { fiscalYear: 2026; programCode: string }): string {
  const programCode = input.programCode.trim();
  if (!programCode) throw new Error('Código de programa vazio para API de destinações PDDEInfo.');
  return `https://webservice.fnde.gov.br/pddeinfo/pddeinfo/sae/get-destinacao/ano/${input.fiscalYear}/programa/${encodeURIComponent(programCode)}`;
}

function appendCommonSchoolParams(url: URL, filter: z.output<typeof yearSchoolFilterSchema>): void {
  url.searchParams.set('ano', String(filter.fiscalYear));
  url.searchParams.set('cnpj', '');
  url.searchParams.set('co_escola', filter.inep);
  url.searchParams.append('co_esfera_adm[]', String(filter.administrationSphere));
  url.searchParams.append('siglaUf[]', filter.uf);
  url.searchParams.set('sg_uf', '');
  url.searchParams.set('co_municipio_fnde', '');
}

export function buildPddeInfoPublicReportUrl(rawFilter: PddeInfoPublicReportFilter): string {
  const filter = reportFilterSchema.parse(rawFilter);
  const url = new URL(BASE_URLS[filter.kind]);

  if (filter.kind === 'BALANCE') {
    url.searchParams.set('mes', filter.month);
    url.searchParams.set('cnpj', filter.cnpj);
    url.searchParams.set('co_programa_fnde', filter.programCode ?? '');
    url.searchParams.append('siglaUf[]', filter.uf);
    url.searchParams.append('co_esfera_adm[]', String(filter.administrationSphere));
    url.searchParams.set('sg_uf', '');
    url.searchParams.set('co_municipio_fnde', '');
  } else {
    appendCommonSchoolParams(url, filter);
    if (filter.kind === 'ATTENDANCE') {
      url.searchParams.set('programa', filter.programCode ?? '');
      url.searchParams.set('destinacao', '');
      url.searchParams.set('tpRelatorio', '1');
    } else if (filter.kind === 'ACCOUNTING') {
      url.searchParams.set('co_programa_fnde', filter.programCode ?? '');
      url.searchParams.set('tpRelatorio', '1');
    } else if (filter.kind === 'REGISTRATION') {
      url.searchParams.set('tp_relatorio', '1');
      url.searchParams.set('st_cadstral', '');
      url.searchParams.set('ds_localizacao', '');
      url.searchParams.set('fimMandato', '');
    } else if (filter.kind === 'SUSPENSION') {
      url.searchParams.set('programa', filter.programCode ?? '');
      url.searchParams.append('tp_suspensao[]', '0');
    } else if (filter.programCode) {
      url.searchParams.append('co_programa_fnde[]', filter.programCode);
    }
  }
  url.searchParams.set('consultar', 'Consultar');
  return url.toString();
}

function cleanText(value: string): string {
  return value.replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim();
}

function sourceErrorMessage(html: string): string | null {
  const text = cleanText(loadHtml(html).text());
  const markers = ['SQLSTATE[', 'ORA-', 'OCIStmtExecute', 'General error:'];
  if (!markers.some((marker) => text.includes(marker))) return null;
  const match = text.match(/(?:SQLSTATE\[[^\]]+\][^<]{0,240}|ORA-\d{5}[^<]{0,240})/i);
  return cleanText(match?.[0] ?? text.slice(0, 500));
}

function parseGovbrReportCards(
  html: string,
  kind: PddeInfoPublicReportKind,
): ParsedPddeInfoPublicReport {
  const $ = loadHtml(html);
  const rows: Array<Record<string, string>> = [];
  $('.govbr-report-card').each((_index, card) => {
    const record: Record<string, string> = {};
    const title = cleanText($(card).find('.govbr-report-card-header h2').first().text());
    const year = cleanText($(card).find('.govbr-report-card-header .year').first().text());
    if (year && /^\d{4}$/.test(year)) record.Ano = year;
    if (title) {
      if (kind === 'ATTENDANCE') record['Nome Escola'] = title;
      if (kind === 'REGISTRATION') record.Escola = title;
    }
    function readItems(container: ReturnType<typeof $>, row: Record<string, string>): void {
      container.find('.govbr-report-card-item').each((_itemIndex, item) => {
        const label = cleanText($(item).find('.label').first().text());
        const value = cleanText($(item).find('.value').first().text());
        if (!label) return;
        if (Object.hasOwn(row, label) && row[label] !== value) {
          throw new PddeInfoPublicReportSourceError('Conflicting repeated field in a GOV.BR report card: ' + label);
        }
        row[label] = value;
      });
    }
    // Balance cards group multiple bank accounts under the same UEx. Read the
    // CNPJ from the source subtitle, not from the request filter; never collapse
    // account blocks into a single row or infer missing identity.
    const accounts = $(card).find('.consulta-saldo-conta');
    if (kind === 'BALANCE' && accounts.length > 0) {
      const identities: string[] = [];
      $(card).find('.govbr-card-subtitle > span').each((_index, span) => {
        const label = cleanText($(span).find('strong').first().text());
        if (canonicalReportHeader(label) !== 'CNPJ') return;
        const raw = cleanText($(span).text()).replace(/^CNPJ:\s*/i, '');
        if (/^\d{14}$/.test(raw)) identities.push(raw);
      });
      if (identities.length !== 1) {
        throw new PddeInfoPublicReportSourceError('Missing or ambiguous CNPJ in balance card subtitle.');
      }
      accounts.each((_index, account) => {
        const row = { ...record, CNPJ: identities[0] };
        readItems($(account), row);
        rows.push(row);
      });
      return;
    }
    readItems($(card), record);
    if (Object.keys(record).length > 0) rows.push(record);
  });
  const headers = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return { kind, headers, rows };
}

function canonicalReportHeader(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

// A exportação atual conserva a estrutura tabular, mas mudou a semântica
// temporal: Data de Liberação é uma coluna distinta, não um alias da ordem.
function isAttendanceHeader(values: string[]): boolean {
  const normalized = values.map(canonicalReportHeader);
  if (!['ANO', 'CODIGO ESCOLA', 'DESTINACAO'].every((field) => normalized.includes(field))) {
    return false;
  }
  if (values.some(isAttendanceOrderHeader)) return true;

  return [
    'NOME ESCOLA', 'CNPJ EXECUTORA', 'PROGRAMA', 'PARCELA',
    'SITUACAO DO PAGAMENTO', 'VALOR CUSTEIO', 'VALOR CAPITAL',
    'VALOR TOTAL', 'DATA DE LIBERACAO',
  ].every((field) => normalized.includes(field));
}

function attendanceExcelUrl(filter: z.output<typeof attendanceFilterSchema>): string {
  const url = new URL(
    'https://webservice.fnde.gov.br/pddeinfo/situacaoatendimentoentidade/situacaoatendimentoentidade/excel',
  );
  url.searchParams.set('an_exercicio', String(filter.fiscalYear));
  url.searchParams.set('cnpj', '');
  url.searchParams.set('co_escola', filter.inep);
  url.searchParams.set('destinacao', '');
  url.searchParams.set('tpRelatorio', '1');
  url.searchParams.set('stpg', "'1'");
  url.searchParams.set('programas', filter.programCode ?? '');
  url.searchParams.set('sg_uf', '');
  url.searchParams.set('esferaAdm', '');
  url.searchParams.set('co_municipio_fnde', '');
  return url.toString();
}

export function buildPddeInfoBulkAttendanceExcelUrl(
  options: Pick<
    FetchPddeInfoBulkAttendanceOptions,
    'fiscalYear' | 'uf' | 'administrationSphere' | 'municipalityFndeCode' | 'programCode'
  >,
): string {
  const uf = (options.uf ?? 'RJ').trim().toUpperCase();
  const administrationSphere = options.administrationSphere ?? 2;
  const municipalityFndeCode = options.municipalityFndeCode ?? '330455';
  if (!/^[A-Z]{2}$/.test(uf)) throw new Error(`UF inválida para exportação PDDEInfo: ${uf}.`);
  if (!Number.isInteger(administrationSphere) || administrationSphere < 1 || administrationSphere > 3) {
    throw new Error('Esfera administrativa inválida para exportação PDDEInfo.');
  }
  if (!/^\d{6}$/.test(municipalityFndeCode)) {
    throw new Error(`Código FNDE do município inválido: ${municipalityFndeCode}.`);
  }
  const url = new URL(
    'https://webservice.fnde.gov.br/pddeinfo/situacaoatendimentoentidade/situacaoatendimentoentidade/excel',
  );
  url.searchParams.set('an_exercicio', String(options.fiscalYear));
  url.searchParams.set('cnpj', '');
  url.searchParams.set('co_escola', '');
  url.searchParams.set('destinacao', '');
  url.searchParams.set('tpRelatorio', '1');
  url.searchParams.set('stpg', "'1'");
  url.searchParams.set('programas', options.programCode ?? '');
  url.searchParams.set('sg_uf', uf);
  url.searchParams.set('esferaAdm', `'${administrationSphere}'`);
  url.searchParams.set('co_municipio_fnde', municipalityFndeCode);
  return url.toString();
}

function excelCellText(cell: ExcelJS.Cell): string {
  return cleanText(cell.text ?? '');
}

export function parsePddeInfoAttendanceHtmlExport(
  html: string,
): ParsedPddeInfoPublicReport {
  const error = sourceErrorMessage(html);
  if (error) {
    throw new PddeInfoPublicReportSourceError(`Exportação de atendimento PDDEInfo retornou erro da fonte: ${error}`);
  }
  const $ = loadHtml(html);
  const rows = $('tr').toArray().map((row) => (
    $(row).find('th,td').toArray().map((cell) => cleanText($(cell).text()))
  ));
  const headerIndex = rows.findIndex(isAttendanceHeader);
  if (headerIndex < 0) {
    throw new Error('Exportação HTML de atendimento PDDEInfo sem cabeçalho reconhecível.');
  }
  const headers = rows[headerIndex];
  const records: Array<Record<string, string>> = [];
  for (const values of rows.slice(headerIndex + 1)) {
    if (values.every((value) => value === '')) continue;
    const record: Record<string, string> = {};
    headers.forEach((header, index) => {
      if (header) record[header] = values[index] ?? '';
    });
    if (record['Código Escola']) records.push(record);
  }
  return { kind: 'ATTENDANCE', headers, rows: records };
}

export async function parsePddeInfoAttendanceWorkbook(
  bytes: Uint8Array,
): Promise<ParsedPddeInfoPublicReport> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(
    Buffer.from(bytes) as unknown as Parameters<typeof workbook.xlsx.load>[0],
  );
  const worksheet = workbook.worksheets[0];
  if (!worksheet) throw new Error('Excel de atendimento PDDEInfo sem planilha.');

  let headerRow = 0;
  let headers: string[] = [];
  worksheet.eachRow((row, rowNumber) => {
    if (headerRow > 0) return;
    const values = row.values instanceof Array
      ? row.values.slice(1).map((_value, index) => excelCellText(row.getCell(index + 1)))
      : [];
    if (isAttendanceHeader(values)) {
      headerRow = rowNumber;
      headers = values;
    }
  });
  if (headerRow === 0) {
    throw new Error('Excel de atendimento PDDEInfo sem cabeçalho tabular reconhecível.');
  }

  const rows: Array<Record<string, string>> = [];
  for (let rowNumber = headerRow + 1; rowNumber <= worksheet.rowCount; rowNumber += 1) {
    const row = worksheet.getRow(rowNumber);
    const values = headers.map((_header, index) => excelCellText(row.getCell(index + 1)));
    if (values.every((value) => value === '')) continue;
    const record: Record<string, string> = {};
    headers.forEach((header, index) => {
      if (header) record[header] = values[index] ?? '';
    });
    rows.push(record);
  }
  return { kind: 'ATTENDANCE', headers, rows };
}

export async function parsePddeInfoAttendanceExport(
  bytes: Uint8Array,
  contentType?: string | null,
): Promise<ParsedPddeInfoPublicReport> {
  const raw = Buffer.from(bytes);
  const isZipWorkbook = raw.length >= 4
    && raw[0] === 0x50
    && raw[1] === 0x4b
    && (raw[2] === 0x03 || raw[2] === 0x05 || raw[2] === 0x07);
  if (isZipWorkbook) return parsePddeInfoAttendanceWorkbook(raw);

  const html = decodeHtml(raw, contentType ?? 'text/html; charset=ISO-8859-1');
  if (/<(?:html|table|tr|td|th)\b/i.test(html)) {
    return parsePddeInfoAttendanceHtmlExport(html);
  }
  throw new Error('Exportação de atendimento PDDEInfo não é XLSX nem HTML tabular reconhecível.');
}

export function parsePddeInfoPublicReport(
  html: string,
  kind: PddeInfoPublicReportKind,
): ParsedPddeInfoPublicReport {
  const error = sourceErrorMessage(html);
  if (error) {
    throw new PddeInfoPublicReportSourceError(`Relatório público do FNDE retornou erro da fonte: ${error}`);
  }

  const $ = loadHtml(html);
  let headers: string[] = [];
  const rows: Array<Record<string, string>> = [];
  $('table').each((_tableIndex, table) => {
    if (headers.length > 0) return;
    const candidateHeaders = $(table).find('tr').first().find('th,td').map((_index, cell) => cleanText($(cell).text())).get();
    if (candidateHeaders.length === 0) return;
    const dataRows = $(table).find('tr').slice(1);
    if (dataRows.length === 0) return;
    headers = candidateHeaders;
    dataRows.each((_rowIndex, row) => {
      const values = $(row).find('th,td').map((_index, cell) => cleanText($(cell).text())).get();
      if (values.length === 0 || values.every((value) => value === '')) return;
      const record: Record<string, string> = {};
      headers.forEach((header, index) => {
        const key = header || `coluna_${index + 1}`;
        record[key] = values[index] ?? '';
      });
      rows.push(record);
    });
  });
  if (rows.length === 0) {
    const cards = parseGovbrReportCards(html, kind);
    if (cards.rows.length > 0) return cards;
    if (loadHtml(html)('.govbr-report-card').length > 0) {
      throw new PddeInfoPublicReportSourceError(
        'Relatório público do FNDE contém cards, mas o layout não pôde ser interpretado.',
      );
    }
  }
  return { kind, headers, rows };
}

// Official reports observed on 25/12/2026 have a legacy Latin-1 shell but
// UTF-8 report cards. Decode only a structurally located, complete card when
// its original bytes are strictly valid UTF-8; leave the shell and legacy cards
// unchanged. The byte offsets come from a one-code-unit-per-byte decode.
function decodeHtml(bytes: Buffer, contentType: string | null): string {
  const charset = contentType?.match(/charset\s*=\s*["']?([^;"'\s]+)/i)?.[1]?.toLowerCase();
  if (charset === 'utf-8' || charset === 'utf8') return bytes.toString('utf8');
  const legacy = new TextDecoder('windows-1252').decode(bytes);
  if (!legacy.includes('govbr-report-card')) return legacy;
  const pending: DefaultTreeAdapterTypes.Node[] = [parse(legacy, { sourceCodeLocationInfo: true })];
  const cards: Array<{ start: number; end: number; text: string }> = [];
  while (pending.length > 0) {
    const node = pending.pop()!;
    if ('attrs' in node && node.attrs.some((attr) =>
      attr.name === 'class' && attr.value.split(/\s+/).includes('govbr-report-card'))) {
      const loc = node.sourceCodeLocation;
      if (loc?.startTag && loc.endTag) {
        const { startOffset: start, endOffset: end } = loc;
        if (start >= 0 && end > start && end <= bytes.length) {
          try {
            const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(start, end));
            if (text !== legacy.slice(start, end)) cards.push({ start, end, text });
          } catch { /* A genuine legacy card retains the declared decoding. */ }
        }
      }
      continue;
    }
    if ('childNodes' in node) pending.push(...node.childNodes);
  }
  let cursor = 0;
  const parts: string[] = [];
  for (const card of cards.sort((left, right) => left.start - right.start)) {
    if (card.start < cursor) return legacy;
    parts.push(legacy.slice(cursor, card.start), card.text);
    cursor = card.end;
  }
  parts.push(legacy.slice(cursor));
  return parts.join('');
}

function coverageThrough(filter: z.output<typeof reportFilterSchema>): string | null {
  if (filter.kind !== 'BALANCE') return null;
  const [month, year] = filter.month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return `${year}-${String(month).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
}

function monthRank(value: string): number {
  const [month, year] = value.split('-').map(Number);
  return year * 100 + month;
}

export async function discoverPddeInfoBalanceMonths(
  options: DiscoverPddeInfoBalanceMonthsOptions = {},
): Promise<string[]> {
  options.signal?.throwIfAborted();
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 25_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  const response = await fetchImpl(BASE_URLS.BALANCE, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; 4CRE-PDDEInfo-Public-Reports/0.5)',
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'pt-BR,pt;q=0.9',
    },
    signal,
  });
  const bytes = Buffer.from(await response.arrayBuffer());
  if (!response.ok) {
    throw new AcquisitionUnavailableError(
      `Formulário público de saldos PDDEInfo retornou HTTP ${response.status}.`,
    );
  }
  const html = decodeHtml(bytes, response.headers.get('content-type'));
  const error = sourceErrorMessage(html);
  if (error) {
    throw new PddeInfoPublicReportSourceError(`Formulário público do FNDE retornou erro da fonte: ${error}`);
  }
  const $ = loadHtml(html);
  const months = new Set<string>();
  $('select[name="mes"] option').each((_index, option) => {
    const value = cleanText($(option).attr('value') ?? $(option).text());
    if (/^(0[1-9]|1[0-2])-2026$/.test(value)) months.add(value);
  });
  return [...months].sort((left, right) => monthRank(right) - monthRank(left));
}

export async function fetchPddeInfoBulkAttendanceReport(
  options: FetchPddeInfoBulkAttendanceOptions,
): Promise<PddeInfoPublicReportResult> {
  const sourceUrl = buildPddeInfoBulkAttendanceExcelUrl(options);
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => new Date().toISOString());
  options.signal?.throwIfAborted();
  const timeoutSignal = AbortSignal.timeout(options.timeoutMs ?? 60_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
  const response = await fetchImpl(sourceUrl, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (compatible; 4CRE-PDDEInfo-Public-Reports/0.7)',
      Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel,application/octet-stream;q=0.9,*/*;q=0.8',
      'Accept-Language': 'pt-BR,pt;q=0.9',
      'Cache-Control': 'no-cache, no-store, max-age=0',
      Pragma: 'no-cache',
    },
    signal,
  });
  const rawBytes = Buffer.from(await response.arrayBuffer());
  if (!response.ok) {
    throw new AcquisitionUnavailableError(
      `Excel público municipal de atendimento PDDEInfo retornou HTTP ${response.status}.`,
    );
  }
  const contentType = response.headers.get('content-type');
  const parsed = await parsePddeInfoAttendanceExport(rawBytes, contentType);
  options.signal?.throwIfAborted();
  return {
    ...parsed,
    via: 'HTTP',
    sourceUrl: response.url || sourceUrl,
    queriedAt: now(),
    html: '',
    rawBytes,
    httpStatus: response.status,
    responseBytes: rawBytes.byteLength,
    coverageThrough: null,
    artifactKind: 'RAW_FILE',
    mediaType: contentType ?? 'application/octet-stream',
    fileExtension: rawBytes[0] === 0x50 && rawBytes[1] === 0x4b ? 'xlsx' : 'html',
  };
}

export async function fetchPddeInfoPublicReport(
  options: FetchPddeInfoPublicReportOptions,
): Promise<PddeInfoPublicReportResult> {
  const filter = reportFilterSchema.parse(options.filter);
  const now = options.now ?? (() => new Date().toISOString());
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? 25_000;

  if (filter.kind === 'ATTENDANCE') {
    const sourceUrl = attendanceExcelUrl(filter);
    try {
      options.signal?.throwIfAborted();
      const timeoutSignal = AbortSignal.timeout(timeoutMs);
      const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
      const response = await fetchImpl(sourceUrl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; 4CRE-PDDEInfo-Public-Reports/0.6)',
          Accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/octet-stream;q=0.9,*/*;q=0.8',
          'Accept-Language': 'pt-BR,pt;q=0.9',
          'Cache-Control': 'no-cache, no-store, max-age=0',
          Pragma: 'no-cache',
        },
        signal,
      });
      const rawBytes = Buffer.from(await response.arrayBuffer());
      if (!response.ok) {
        throw new AcquisitionUnavailableError(
          `Excel público de atendimento PDDEInfo retornou HTTP ${response.status}.`,
        );
      }
      const contentType = response.headers.get('content-type');
      const parsed = await parsePddeInfoAttendanceExport(rawBytes, contentType);
      options.signal?.throwIfAborted();
      return {
        ...parsed,
        via: 'HTTP',
        sourceUrl: response.url || sourceUrl,
        queriedAt: now(),
        html: '',
        rawBytes,
        httpStatus: response.status,
        responseBytes: rawBytes.byteLength,
        coverageThrough: null,
        artifactKind: 'RAW_FILE',
        mediaType: contentType ?? 'application/octet-stream',
        fileExtension: rawBytes[0] === 0x50 && rawBytes[1] === 0x4b ? 'xlsx' : 'html',
      };
    } catch (cause) {
      options.signal?.throwIfAborted();
      if (!options.browserFallback) throw cause;
      // O HTML em cards permanece como fallback quando o export oficial fica indisponível.
    }
  }

  const sourceUrl = buildPddeInfoPublicReportUrl(filter);
  const strategies: Array<AcquisitionStrategy<{
    html: string;
    rawBytes: Buffer;
    sourceUrl: string;
    queriedAt: string;
    httpStatus: number | null;
  }>> = [{
    kind: 'HTTP',
    run: async () => {
      options.signal?.throwIfAborted();
      try {
        const timeoutSignal = AbortSignal.timeout(timeoutMs);
        const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;
        const response = await fetchImpl(sourceUrl, {
          headers: {
            'User-Agent': 'Mozilla/5.0 (compatible; 4CRE-PDDEInfo-Public-Reports/0.5)',
            Accept: 'text/html,application/xhtml+xml',
            'Accept-Language': 'pt-BR,pt;q=0.9',
          'Cache-Control': 'no-cache, no-store, max-age=0',
          Pragma: 'no-cache',
          },
          signal,
        });
        const bytes = Buffer.from(await response.arrayBuffer());
        if (!response.ok) {
          const message = `Relatório público PDDEInfo retornou HTTP ${response.status}.`;
          if (response.status === 403 || response.status === 408 || response.status === 425 || response.status === 429 || response.status >= 500) {
            throw new AcquisitionUnavailableError(message);
          }
          throw new Error(message);
        }
        return {
          html: decodeHtml(bytes, response.headers.get('content-type')),
          rawBytes: bytes,
          sourceUrl: response.url || sourceUrl,
          queriedAt: now(),
          httpStatus: response.status,
        };
      } catch (cause) {
        options.signal?.throwIfAborted();
        if (cause instanceof AcquisitionUnavailableError) throw cause;
        if (cause instanceof Error && /^Relatório público PDDEInfo retornou HTTP/.test(cause.message)) throw cause;
        throw new AcquisitionUnavailableError('Consulta HTTP do relatório público PDDEInfo ficou indisponível.', { cause });
      }
    },
  }];

  if (options.browserFallback) {
    strategies.push({
      kind: 'BROWSER_ASSISTED',
      run: async () => {
        options.signal?.throwIfAborted();
        const { collectWithAssistedBrowser } = await import('./browser-assisted-source');
        const result = await collectWithAssistedBrowser({
          url: sourceUrl,
          interactive: options.interactiveBrowser ?? false,
          ...(options.signal ? { signal: options.signal } : {}),
          ...(options.onIntervention ? { onIntervention: options.onIntervention } : {}),
        });
        const rawBytes = Buffer.from(result.html, 'utf8');
        return {
          html: result.html,
          rawBytes,
          sourceUrl: result.sourceUrl,
          queriedAt: result.queriedAt,
          httpStatus: null,
        };
      },
    });
  }

  const acquired = await acquireWithFallback(strategies);
  options.signal?.throwIfAborted();
  const parsed = parsePddeInfoPublicReport(acquired.value.html, filter.kind);
  return {
    ...parsed,
    via: acquired.via as 'HTTP' | 'BROWSER_ASSISTED',
    sourceUrl: acquired.value.sourceUrl,
    queriedAt: acquired.value.queriedAt,
    html: acquired.value.html,
    rawBytes: acquired.value.rawBytes,
    httpStatus: acquired.value.httpStatus,
    responseBytes: acquired.value.rawBytes.byteLength,
    coverageThrough: coverageThrough(filter),
    artifactKind: 'RAW_HTML',
    mediaType: 'text/html',
    fileExtension: 'html',
  };
}
