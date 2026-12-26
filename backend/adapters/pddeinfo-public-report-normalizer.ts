import { z } from 'zod';
import { sumMoneyCents } from '../core/money';
import { isoDateSchema } from '../core/schemas';

const cnpjSchema = z.string().regex(/^\d{14}$/);
const inepSchema = z.string().regex(/^\d{8}$/);

export interface PddeInfoAttendanceObservation {
  fiscalYear: 2026;
  schoolInep: string;
  uexCnpj: string;
  schoolName: string;
  programName: string;
  destination: string;
  studentCount: number | null;
  costCents: number;
  capitalCents: number;
  totalCents: number;
  paymentOrderDate: string;
}

// Explicitly different official observation: absence of an order date is not
// evidence of the date of an order or of a bank credit.
export interface PddeInfoAttendanceReleaseObservation extends Omit<PddeInfoAttendanceObservation, 'paymentOrderDate'> {
  releaseDate: string;
  sourceInstallment: string | null;
  sourcePaymentStatus: string | null;
}

export interface PddeInfoBalanceObservation {
  coverageThrough: string;
  uexCnpj: string;
  bank: string;
  agency: string;
  account: string;
  programName: string;
  checkingBalanceCents: number;
  fundBalanceCents: number;
  savingsBalanceCents: number;
  rdbCdbBalanceCents: number;
  investmentBalanceCents: number;
  totalReportedBalanceCents: number;
}

export interface PddeInfoAccountingObservation {
  fiscalYear: 2026;
  programName: string;
  schoolInep: string;
  uexCnpj: string;
  accountingStatus: string;
  paymentSuspended: boolean;
  expectedTotalCents: number;
}

export interface PddeInfoRegistrationObservation {
  fiscalYear: 2026;
  schoolInep: string;
  schoolName: string;
  location: string | null;
  uexCnpj: string | null;
  uexName: string | null;
  network: string | null;
  mandateStatus: string | null;
  mandateEndDate: string | null;
  updatedDate: string | null;
  updatedTime: string | null;
  phone: string | null;
}

export interface PddeInfoAccountOpeningObservation {
  fiscalYear: 2026;
  schoolInep: string;
  uexCnpj: string | null;
  programName: string | null;
  bank: string | null;
  agency: string | null;
  account: string | null;
  status: string;
}

export interface PddeInfoSuspensionObservation {
  fiscalYear: 2026;
  schoolInep: string;
  uexCnpj: string | null;
  programName: string | null;
  destination: string | null;
  suspensionType: string;
  detail: string | null;
}


function canonicalHeader(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function valueByHeader(
  row: Record<string, string>,
  candidates: readonly string[],
): string | null {
  const wanted = candidates.map(canonicalHeader);
  const entries = Object.entries(row).map(([key, value]) => ({ key: canonicalHeader(key), value: value.trim() }));
  // Prefer the exact semantic column. In the December municipal export,
  // "Código Município IBGE" precedes "Código Escola".
  const exact = entries.filter((entry) => wanted.includes(entry.key));
  const matching = exact.length > 0 ? exact : entries.filter((entry) =>
    wanted.some((candidate) => entry.key.includes(candidate)));
  const values = [...new Set(matching.map((entry) => entry.value))];
  if (values.length > 1) throw new Error('Relatório PDDEInfo contém cabeçalhos ambíguos: ' + candidates.join(' / '));
  return values[0] || null;
}

function digitsOrNull(value: string | null, length: number): string | null {
  if (!value) return null;
  const digits = value.replace(/\D/g, '');
  return digits.length === length ? digits : null;
}

function optionalBrazilianDate(value: string | null): string | null {
  if (!value) return null;
  const match = value.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) return null;
  return isoDateSchema.parse(`${match[3]}-${match[2]}-${match[1]}`);
}

function rowFiscalYear(row: Record<string, string>): 2026 {
  const raw = valueByHeader(row, ['Ano']);
  if (raw && Number(raw) !== 2026) throw new Error(`Relatório público fora do exercício 2026: ${raw}.`);
  return 2026;
}

function required(row: Record<string, string>, key: string): string {
  const value = row[key]?.trim();
  if (!value) throw new Error(`Relatório público PDDEInfo sem campo obrigatório: ${key}.`);
  return value;
}

function requiredByHeader(row: Record<string, string>, candidates: readonly string[]): string {
  const value = valueByHeader(row, candidates);
  if (!value) {
    throw new Error(`Relatório público PDDEInfo sem campo obrigatório: ${candidates.join(' / ')}.`);
  }
  return value;
}

export function parseBrazilianMoneyCents(value: string): number {
  const normalized = value.trim().replace(/^R\$\s*/i, '');
  if (!/^-?\d{1,3}(?:\.\d{3})*,\d{2}$|^-?\d+,\d{2}$/.test(normalized)) {
    throw new Error(`Valor monetário brasileiro inválido: ${value}.`);
  }
  const negative = normalized.startsWith('-');
  const unsigned = negative ? normalized.slice(1) : normalized;
  const [integerPart, fractionPart] = unsigned.split(',');
  const units = BigInt(integerPart.replace(/\./g, ''));
  const cents = units * 100n + BigInt(fractionPart);
  const signed = negative ? -cents : cents;
  const number = Number(signed);
  if (!Number.isSafeInteger(number)) throw new RangeError(`Valor monetário fora da faixa segura: ${value}.`);
  return number;
}

function brazilianDateToIso(value: string): string {
  const match = value.trim().match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!match) throw new Error(`Data brasileira inválida: ${value}.`);
  return isoDateSchema.parse(`${match[3]}-${match[2]}-${match[1]}`);
}

function normalizeAttendanceFacts(row: Record<string, string>): Omit<PddeInfoAttendanceObservation,'paymentOrderDate'> {
  const fiscalYear = Number(requiredByHeader(row, ['Ano']));
  if (fiscalYear !== 2026) throw new Error(`Atendimento fora do exercício 2026: ${fiscalYear}.`);
  const costCents = parseBrazilianMoneyCents(requiredByHeader(row, ['Valor Custeio']));
  const capitalCents = parseBrazilianMoneyCents(requiredByHeader(row, ['Valor Capital']));
  const totalCents = parseBrazilianMoneyCents(requiredByHeader(row, ['Valor Total']));
  if (sumMoneyCents([costCents, capitalCents], 'total do atendimento') !== totalCents) {
    throw new Error('Relatório de atendimento contém total diferente de custeio + capital.');
  }
  return {
    fiscalYear: 2026,
    schoolInep: inepSchema.parse(requiredByHeader(row, ['Código Escola', 'Cód. da Escola', 'Código']).replace(/\D/g, '')),
    uexCnpj: cnpjSchema.parse(requiredByHeader(row, ['CNPJ Executora']).replace(/\D/g, '')),
    schoolName: requiredByHeader(row, ['Nome Escola', 'Escola']),
    programName: requiredByHeader(row, ['Programa']),
    destination: requiredByHeader(row, ['Destinação']),
    studentCount: (() => {
      const raw = valueByHeader(row, ['Quantidade Alunos', 'Qtd. Alunos']);
      if (!raw) return null;
      const value = Number(raw.replace(/\D/g, ''));
      return Number.isSafeInteger(value) && value >= 0 ? value : null;
    })(),
    costCents,
    capitalCents,
    totalCents,
  };
}

/** The order date requires an explicit, unambiguous semantic header. */
export function isAttendanceOrderHeader(header: string): boolean {
  return ['Data da Ord. de Pagamento', 'Data da Ord. Pagamento', 'Data da Ordem de Pagamento', 'Data da Ordem Pagamento'].map(canonicalHeader).includes(canonicalHeader(header));
}
export function explicitAttendanceOrderValue(row: Record<string, string>): string | null {
  const values = [...new Set(Object.entries(row).filter(([key]) => isAttendanceOrderHeader(key)).map(([,value]) => value.trim()))];
  if (values.length > 1) throw new Error('Data da Ordem de Pagamento ambígua.');
  return values[0] || null;
}
export function normalizeAttendanceRow(row: Record<string, string>): PddeInfoAttendanceObservation {
  if (
    !explicitAttendanceOrderValue(row)
    && Object.keys(row).some((key) => canonicalHeader(key) === 'DATA DE LIBERACAO')
  ) {
    throw new Error('Atendimento PDDEInfo: fonte informa Data de Liberação, mas não demonstra Data da Ordem de Pagamento; evidência de ordem não promovida.');
  }
  return {
    ...normalizeAttendanceFacts(row),
    paymentOrderDate: brazilianDateToIso(explicitAttendanceOrderValue(row) ?? (()=>{ throw new Error('Relatório PDDEInfo sem campo obrigatório: Data da Ord. de Pagamento.'); })()),
  };
}

export function normalizeAttendanceReleaseRow(row: Record<string, string>): PddeInfoAttendanceReleaseObservation | null {
  // A similar name or another date column is insufficient.
  const releaseHeaders = Object.entries(row).filter(([key]) => canonicalHeader(key) === 'DATA DE LIBERACAO');
  if (releaseHeaders.length === 0) return null;
  const values = [...new Set(releaseHeaders.map(([,value]) => value.trim()))];
  if (values.length !== 1) throw new Error('Data de Liberação ambígua.');
  if (!values[0]) return null;
  return {
    ...normalizeAttendanceFacts(row),
    releaseDate: brazilianDateToIso(values[0]),
    sourceInstallment: valueByHeader(row, ['Parcela']),
    sourcePaymentStatus: valueByHeader(row, ['Situação do Pagamento']),
  };
}

export function normalizeBalanceRow(
  row: Record<string, string>,
  coverageThrough: string,
): PddeInfoBalanceObservation {
  const coverage = isoDateSchema.parse(coverageThrough);
  if (!coverage.startsWith('2026-')) throw new Error(`Saldo fora da cobertura 2026: ${coverage}.`);
  const checkingBalanceCents = parseBrazilianMoneyCents(required(row, 'Saldo Conta'));
  const fundBalanceCents = parseBrazilianMoneyCents(required(row, 'Saldo Fundos'));
  const savingsBalanceCents = parseBrazilianMoneyCents(required(row, 'Saldo Poupança'));
  const rdbCdbBalanceCents = parseBrazilianMoneyCents(required(row, 'Saldo RDB/CDB'));
  const investmentBalanceCents = sumMoneyCents(
    [fundBalanceCents, savingsBalanceCents, rdbCdbBalanceCents],
    'saldo total aplicado',
  );
  return {
    coverageThrough: coverage,
    uexCnpj: cnpjSchema.parse(required(row, 'CNPJ').replace(/\D/g, '')),
    bank: required(row, 'Banco'),
    agency: required(row, 'Agência'),
    account: required(row, 'Conta'),
    programName: requiredByHeader(row, ['Descrição Programa FNDE', 'Programa']),
    checkingBalanceCents,
    fundBalanceCents,
    savingsBalanceCents,
    rdbCdbBalanceCents,
    investmentBalanceCents,
    totalReportedBalanceCents: sumMoneyCents(
      [checkingBalanceCents, investmentBalanceCents],
      'saldo total informado',
    ),
  };
}

export function normalizeAccountingRow(row: Record<string, string>): PddeInfoAccountingObservation {
  const fiscalYear = Number(requiredByHeader(row, ['Ano']));
  if (fiscalYear !== 2026) throw new Error(`Prestação de contas fora do exercício 2026: ${fiscalYear}.`);
  const suspension = requiredByHeader(row, ['Suspensão de Pagamento UEx', 'Suspensão UEx'])
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
  if (!['SIM', 'NAO'].includes(suspension)) throw new Error(`Situação de suspensão desconhecida: ${suspension}.`);
  return {
    fiscalYear: 2026,
    programName: requiredByHeader(row, ['Programa']),
    schoolInep: inepSchema.parse(requiredByHeader(row, ['Código da Escola', 'Código Escola', 'Código']).replace(/\D/g, '')),
    uexCnpj: cnpjSchema.parse(requiredByHeader(row, ['CNPJ da Executora', 'CNPJ Executora UEx']).replace(/\D/g, '')),
    accountingStatus: requiredByHeader(row, ['Situação Prestação de Contas UEx', 'Situação PC UEx']),
    paymentSuspended: suspension === 'SIM',
    expectedTotalCents: parseBrazilianMoneyCents(requiredByHeader(row, ['Valor Total Previsto'])),
  };
}


export function normalizeRegistrationRow(row: Record<string, string>): PddeInfoRegistrationObservation {
  rowFiscalYear(row);
  const schoolInep = digitsOrNull(valueByHeader(row, ['Código Escola', 'Código INEP', 'Código']), 8);
  if (!schoolInep) throw new Error('Relatório cadastral sem Código Escola válido.');
  return {
    fiscalYear: 2026,
    schoolInep,
    schoolName: valueByHeader(row, ['Escola', 'Nome Escola']) ?? schoolInep,
    location: valueByHeader(row, ['Localização']),
    uexCnpj: digitsOrNull(valueByHeader(row, ['CNPJ UEX', 'CNPJ Executora']), 14),
    uexName: valueByHeader(row, ['Razão Social', 'Nome Executora']),
    network: valueByHeader(row, ['Rede de Atendimento', 'Rede de Ensino']),
    mandateStatus: valueByHeader(row, ['Mandato Dirigente']),
    mandateEndDate: optionalBrazilianDate(valueByHeader(row, ['Data Fim do Mandato'])),
    updatedDate: optionalBrazilianDate(valueByHeader(row, ['Data Atualização'])),
    updatedTime: valueByHeader(row, ['Hora Atualização']),
    phone: (() => {
      const ddd = valueByHeader(row, ['DDD']);
      const phone = valueByHeader(row, ['Telefone']);
      return phone ? [ddd, phone].filter(Boolean).join(' ') : null;
    })(),
  };
}

export function normalizeAccountOpeningRow(row: Record<string, string>): PddeInfoAccountOpeningObservation {
  rowFiscalYear(row);
  const schoolInep = digitsOrNull(valueByHeader(row, ['Código Escola', 'Código INEP', 'Código']), 8);
  if (!schoolInep) throw new Error('Relatório de abertura de conta sem Código Escola válido.');
  const status = valueByHeader(row, ['Situação']);
  if (!status) throw new Error('Relatório de abertura de conta sem coluna Situação.');
  return {
    fiscalYear: 2026,
    schoolInep,
    uexCnpj: digitsOrNull(valueByHeader(row, ['CNPJ UEX', 'CNPJ Executora', 'CNPJ']), 14),
    programName: valueByHeader(row, ['Programa']),
    bank: valueByHeader(row, ['Banco']),
    agency: valueByHeader(row, ['Agência']),
    account: valueByHeader(row, ['Conta']),
    status,
  };
}

export function normalizeSuspensionRow(row: Record<string, string>): PddeInfoSuspensionObservation {
  rowFiscalYear(row);
  const schoolInep = digitsOrNull(valueByHeader(row, ['Código Escola', 'Código INEP', 'Código']), 8);
  if (!schoolInep) throw new Error('Relatório de suspensão sem Código Escola válido.');
  const suspensionType = valueByHeader(row, ['Tipo de Suspensão', 'Suspensão', 'Motivo Suspensão', 'Motivo']);
  if (!suspensionType) throw new Error('Relatório de suspensão sem motivo/tipo identificável.');
  return {
    fiscalYear: 2026,
    schoolInep,
    uexCnpj: digitsOrNull(valueByHeader(row, ['CNPJ UEX', 'CNPJ Executora', 'CNPJ']), 14),
    programName: valueByHeader(row, ['Programa']),
    destination: valueByHeader(row, ['Destinação']),
    suspensionType,
    detail: valueByHeader(row, ['Descrição', 'Detalhe', 'Orientação']),
  };
}
