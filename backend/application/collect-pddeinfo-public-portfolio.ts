import { z } from 'zod';
import {
  discoverPddeInfoBalanceMonths,
  fetchPddeInfoBulkAttendanceReport,
  fetchPddeInfoPublicReport,
  type FetchPddeInfoBulkAttendanceOptions,
  type FetchPddeInfoPublicReportOptions,
  type PddeInfoPublicReportKind,
  type PddeInfoPublicReportResult,
} from '../adapters/pddeinfo-public-reports';
import {
  normalizeAccountingRow,
  normalizeAccountOpeningRow,
  normalizeAttendanceRow,
  normalizeAttendanceReleaseRow,
  normalizeBalanceRow,
  normalizeRegistrationRow,
  normalizeSuspensionRow,
  type PddeInfoAccountingObservation,
  type PddeInfoAccountOpeningObservation,
  type PddeInfoAttendanceObservation,
  type PddeInfoAttendanceReleaseObservation,
  type PddeInfoBalanceObservation,
  type PddeInfoRegistrationObservation,
  type PddeInfoSuspensionObservation,
} from '../adapters/pddeinfo-public-report-normalizer';
import { assertCurrentFiscalYear } from '../core/fiscal-scope';
import { runRateLimitedSettled } from '../runtime/rate-limited-queue';

const schoolSchema = z.object({
  inep: z.string().regex(/^\d{8}$/),
  sme: z.string().regex(/^\d{7}$/),
  nome: z.string().min(1),
  cnpj: z.string().min(1).optional(),
}).strict();

export interface PublicPortfolioSchool {
  inep: string;
  sme: string;
  nome: string;
  cnpj?: string;
}

export type PublicPortfolioFetchReport = (
  options: FetchPddeInfoPublicReportOptions,
) => Promise<PddeInfoPublicReportResult>;

export type PublicPortfolioFetchBulkAttendance = (
  options: FetchPddeInfoBulkAttendanceOptions,
) => Promise<PddeInfoPublicReportResult>;

export type DiscoverBalanceMonths = (signal?: AbortSignal) => Promise<string[]>;
export type BalanceCollectionMode = 'LATEST' | 'ALL_AVAILABLE_2026';

export interface PublicPortfolioFailure {
  kind: 'ATTENDANCE_BULK' | 'ATTENDANCE' | 'ACCOUNTING' | 'REGISTRATION' | 'ACCOUNT_OPENING' | 'SUSPENSION' | 'BALANCE' | 'BALANCE_MONTH_DISCOVERY' | 'BALANCE_IDENTITY';
  schoolInep?: string;
  cnpj?: string;
  month?: string;
  error: string;
}

export interface PublicPortfolioArtifact {
  kind: PddeInfoPublicReportKind;
  schoolInep?: string;
  cnpj?: string;
  queriedAt: string;
  sourceUrl: string;
  coverageThrough: string | null;
  rawBytes: Buffer;
  artifactKind?: 'RAW_HTML' | 'RAW_FILE';
  mediaType?: string;
  fileExtension?: 'html' | 'xlsx';
}

export interface PortfolioBalanceObservation extends PddeInfoBalanceObservation {
  schoolIneps: string[];
}

export interface PddeInfoPublicPortfolioResult {
  attendance: PddeInfoAttendanceObservation[];
  attendanceReleaseSchemaObserved?: boolean;
  attendanceReleases?: Array<PddeInfoAttendanceReleaseObservation & {sourceUrl:string;queriedAt:string}>;
  accounting: PddeInfoAccountingObservation[];
  registrations: PddeInfoRegistrationObservation[];
  accountOpenings: PddeInfoAccountOpeningObservation[];
  suspensions: PddeInfoSuspensionObservation[];
  balances: PortfolioBalanceObservation[];
  failures: PublicPortfolioFailure[];
  artifacts: PublicPortfolioArtifact[];
  balanceReferenceMonth: string | null;
  coverageThrough: string | null;
}

export interface CollectPddeInfoPublicPortfolioOptions {
  schools: PublicPortfolioSchool[];
  fiscalYear: 2026;
  fetchReport?: PublicPortfolioFetchReport;
  fetchBulkAttendance?: PublicPortfolioFetchBulkAttendance;
  discoverBalanceMonths?: DiscoverBalanceMonths;
  balanceMode?: BalanceCollectionMode;
  browserFallback?: boolean;
  signal?: AbortSignal;
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function digits(value: string): string {
  return value.replace(/\D/g, '');
}

function normalizedCnpj(value: string | undefined): string | null {
  if (!value) return null;
  const result = digits(value);
  return /^\d{14}$/.test(result) ? result : null;
}

function monthRank(value: string): number {
  const match = /^(0[1-9]|1[0-2])-2026$/.exec(value);
  if (!match) return -1;
  return 202600 + Number(match[1]);
}

function valid2026Months(values: readonly string[]): string[] {
  return [...new Set(values)]
    .filter((value) => /^(0[1-9]|1[0-2])-2026$/.test(value))
    .sort((left, right) => monthRank(right) - monthRank(left));
}

function artifact(
  report: PddeInfoPublicReportResult,
  identity: { schoolInep?: string; cnpj?: string },
): PublicPortfolioArtifact {
  return {
    kind: report.kind,
    ...(identity.schoolInep ? { schoolInep: identity.schoolInep } : {}),
    ...(identity.cnpj ? { cnpj: identity.cnpj } : {}),
    queriedAt: report.queriedAt,
    sourceUrl: report.sourceUrl,
    coverageThrough: report.coverageThrough,
    rawBytes: report.rawBytes,
    artifactKind: report.artifactKind ?? 'RAW_HTML',
    mediaType: report.mediaType ?? 'text/html',
    fileExtension: report.fileExtension ?? 'html',
  };
}

export async function collectPddeInfoPublicPortfolio(
  options: CollectPddeInfoPublicPortfolioOptions,
): Promise<PddeInfoPublicPortfolioResult> {
  assertCurrentFiscalYear(options.fiscalYear);
  options.signal?.throwIfAborted();
  const schools = z.array(schoolSchema).min(1).max(163).parse(options.schools);
  const uniqueIneps = new Set(schools.map((school) => school.inep));
  if (uniqueIneps.size !== schools.length) {
    throw new Error('A carteira pública FNDE contém INEP duplicado.');
  }

  const fetchReport = options.fetchReport ?? fetchPddeInfoPublicReport;
  // Quando o chamador injeta fetchReport (principalmente testes), não abrimos
  // uma segunda rota de rede implicitamente. Em produção, o XLSX municipal é
  // a fonte primária de atendimento e as consultas individuais ficam como fallback.
  const fetchBulkAttendance = options.fetchBulkAttendance
    ?? (options.fetchReport ? undefined : fetchPddeInfoBulkAttendanceReport);
  const discoverMonths = options.discoverBalanceMonths
    ?? ((signal?: AbortSignal) => discoverPddeInfoBalanceMonths(signal ? { signal } : {}));
  const browserFallback = options.browserFallback ?? true;
  const balanceMode = options.balanceMode ?? 'LATEST';
  const attendance: PddeInfoAttendanceObservation[] = [];
  let attendanceReleaseSchemaObserved = false;
  const attendanceReleases: NonNullable<PddeInfoPublicPortfolioResult['attendanceReleases']> = [];
  const accounting: PddeInfoAccountingObservation[] = [];
  const registrations: PddeInfoRegistrationObservation[] = [];
  const accountOpenings: PddeInfoAccountOpeningObservation[] = [];
  const suspensions: PddeInfoSuspensionObservation[] = [];
  const balances: PortfolioBalanceObservation[] = [];
  const failures: PublicPortfolioFailure[] = [];
  const artifacts: PublicPortfolioArtifact[] = [];
  const attendanceCoveredIneps = new Set<string>();

  const masterCnpj = new Map(schools.map((school) => [school.inep, normalizedCnpj(school.cnpj)]));
  function verifySchool(inep: string, cnpj?: string | null, expectedInep?: string): void {
    if (expectedInep && inep !== expectedInep) throw new Error('Relatório retornou INEP divergente da consulta.');
    const expectedCnpj = masterCnpj.get(inep);
    if (expectedCnpj && cnpj && cnpj !== expectedCnpj) throw new Error('Relatório retornou CNPJ divergente da escola.');
  }
  function preserveAttendanceRelease(row: Record<string,string>, report: PddeInfoPublicReportResult, expectedInep?: string): PddeInfoAttendanceReleaseObservation | null {
    const observation = normalizeAttendanceReleaseRow(row);
    if (!observation || !uniqueIneps.has(observation.schoolInep)) return observation;
    verifySchool(observation.schoolInep, observation.uexCnpj, expectedInep);
    attendanceReleases.push({...observation,sourceUrl:report.sourceUrl,queriedAt:report.queriedAt}); return observation;
  }

  if (fetchBulkAttendance) {
    try {
      const report = await fetchBulkAttendance({
        fiscalYear: 2026,
        uf: 'RJ',
        administrationSphere: 2,
        municipalityFndeCode: '330455',
        ...(options.signal ? { signal: options.signal } : {}),
      });
      options.signal?.throwIfAborted();
      artifacts.push(artifact(report, {}));
      if (report.headers.some(k=>k.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase()==="DATA DE LIBERACAO")) attendanceReleaseSchemaObserved = true;
      const bulkErrors = new Set<string>();
      const bulkOrders: PddeInfoAttendanceObservation[] = [];
      for (const row of report.rows) {
        try {
          const release = preserveAttendanceRelease(row, report);
          if (release) { attendanceReleaseSchemaObserved = true; if (uniqueIneps.has(release.schoolInep)) attendanceCoveredIneps.add(release.schoolInep); if (!Object.keys(row).some(k => /Data da Ord\./i.test(k))) continue; }
          const normalized = normalizeAttendanceRow(row);
          if (!uniqueIneps.has(normalized.schoolInep)) continue;
          verifySchool(normalized.schoolInep, normalized.uexCnpj);
          bulkOrders.push(normalized);
        } catch (cause) { bulkErrors.add(errorText(cause)); }
      }
      if (bulkErrors.size > 0) {
        // Do not claim complete order coverage from a partial bulk report.
        throw new Error([...bulkErrors].sort().join('; '));
      }
      attendance.push(...bulkOrders);
      for (const row of bulkOrders) attendanceCoveredIneps.add(row.schoolInep);
    } catch (cause) {
      options.signal?.throwIfAborted();
      failures.push({ kind: 'ATTENDANCE_BULK', error: errorText(cause) });
    }
  }

  // Uma tarefa por fonte, não cinco consultas sequenciais sob um único
  // deadline de 35 s. O rate-limit passa a contar consultas lógicas, não
  // escolas, mantendo a concorrência real e reduzindo a pressão na origem.
  const schoolKinds = ['ATTENDANCE', 'ACCOUNTING', 'REGISTRATION', 'ACCOUNT_OPENING', 'SUSPENSION'] as const;
  const schoolTasks = schools.flatMap((school) => schoolKinds
    .filter((kind) => kind !== 'ATTENDANCE' || !attendanceCoveredIneps.has(school.inep))
    .map((kind) => ({ school, kind })));
  const reportResults = await runRateLimitedSettled(schoolTasks, async ({ school, kind }, { signal }) => {
    signal?.throwIfAborted();
    if (kind === 'ATTENDANCE' && attendanceCoveredIneps.has(school.inep)) return;
    const report = await fetchReport({
      filter: { kind, fiscalYear: 2026, inep: school.inep },
      browserFallback,
      ...(signal ? { signal } : {}),
    });
    signal?.throwIfAborted();
    artifacts.push(artifact(report, { schoolInep: school.inep }));
    if (kind === 'ATTENDANCE') {
      if (report.headers.some(k=>k.normalize("NFD").replace(/[\u0300-\u036f]/g,"").toUpperCase()==="DATA DE LIBERACAO")) attendanceReleaseSchemaObserved = true;
      const errors = new Set<string>();
      const orders: PddeInfoAttendanceObservation[] = [];
      for (const row of report.rows) {
        try {
          const release = preserveAttendanceRelease(row, report, school.inep);
          if (release) { attendanceReleaseSchemaObserved = true; attendanceCoveredIneps.add(release.schoolInep); if (!Object.keys(row).some(k => /Data da Ord\./i.test(k))) continue; }
          const normalized = normalizeAttendanceRow(row);
          verifySchool(normalized.schoolInep, normalized.uexCnpj, school.inep);
          orders.push(normalized);
        } catch (cause) { errors.add(errorText(cause)); }
      }
      if (errors.size > 0) throw new Error([...errors].sort().join('; '));
      attendance.push(...orders);
      if (orders.length > 0) attendanceCoveredIneps.add(school.inep);
      return;
    }
    for (const row of report.rows) {
      switch (kind) {
        case 'ACCOUNTING': { const entry = normalizeAccountingRow(row); verifySchool(entry.schoolInep,entry.uexCnpj,school.inep); accounting.push(entry); break; }
        case 'REGISTRATION': { const entry=normalizeRegistrationRow(row); verifySchool(entry.schoolInep,entry.uexCnpj,school.inep); registrations.push(entry); break; }
        case 'ACCOUNT_OPENING': { const entry=normalizeAccountOpeningRow(row); verifySchool(entry.schoolInep,entry.uexCnpj,school.inep); accountOpenings.push(entry); break; }
        case 'SUSPENSION': { const entry=normalizeSuspensionRow(row); verifySchool(entry.schoolInep,entry.uexCnpj,school.inep); suspensions.push(entry); break; }
      }
    }
  }, {
    concurrency: 3,
    intervalCap: 6,
    intervalMs: 5_000,
    timeoutMs: 35_000,
    strict: true,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  reportResults.forEach((result, index) => {
    if (result.status === 'rejected') {
      const { school, kind } = schoolTasks[index];
      failures.push({ kind, schoolInep: school.inep, error: errorText(result.reason) });
    }
  });
  let availableBalanceMonths: string[] = [];
  try {
    availableBalanceMonths = valid2026Months(await discoverMonths(options.signal));
    options.signal?.throwIfAborted();
  } catch (cause) {
    options.signal?.throwIfAborted();
    failures.push({ kind: 'BALANCE_MONTH_DISCOVERY', error: errorText(cause) });
  }
  const balanceReferenceMonth = availableBalanceMonths[0] ?? null;
  const monthsToCollect = balanceMode === 'ALL_AVAILABLE_2026'
    ? availableBalanceMonths
    : balanceReferenceMonth ? [balanceReferenceMonth] : [];

  const cnpjSchools = new Map<string, Set<string>>();

  // A identidade financeira da carteira não pode depender do parser de Atendimento.
  // Quando o CNPJ já foi obtido pela consulta por escola, ele é suficiente para
  // consultar o relatório de saldo. Atendimento apenas complementa a identidade.
  for (const school of schools) {
    const cnpj = normalizedCnpj(school.cnpj);
    if (!cnpj) continue;
    const bucket = cnpjSchools.get(cnpj) ?? new Set<string>();
    bucket.add(school.inep);
    cnpjSchools.set(cnpj, bucket);
  }

  for (const observation of attendance) {
    const cnpj = normalizedCnpj(observation.uexCnpj);
    if (!cnpj) continue;
    const bucket = cnpjSchools.get(cnpj) ?? new Set<string>();
    bucket.add(observation.schoolInep);
    cnpjSchools.set(cnpj, bucket);
  }

  if (monthsToCollect.length > 0 && cnpjSchools.size === 0) {
    failures.push({
      kind: 'BALANCE_IDENTITY',
      month: balanceReferenceMonth ?? undefined,
      error: 'PDDEInfo anunciou competência de saldo, mas nenhuma identidade CNPJ válida estava disponível para consultar a carteira.',
    });
  }

  let coverageThrough: string | null = null;
  const balanceTasks = [...cnpjSchools.keys()].sort().flatMap((cnpj) => (
    monthsToCollect.map((month) => ({ cnpj, month }))
  ));
  if (balanceTasks.length > 0) {
    const results = await runRateLimitedSettled(balanceTasks, async ({ cnpj, month }, { signal }) => {
      signal?.throwIfAborted();
      const report = await fetchReport({
        filter: { kind: 'BALANCE', month, cnpj },
        browserFallback,
        ...(signal ? { signal } : {}),
      });
      signal?.throwIfAborted();
      artifacts.push(artifact(report, { cnpj }));
      if (report.coverageThrough) {
        coverageThrough = coverageThrough === null
          ? report.coverageThrough
          : [coverageThrough, report.coverageThrough].sort().at(-1) ?? coverageThrough;
      }
      const schoolIneps = [...(cnpjSchools.get(cnpj) ?? new Set<string>())].sort();
      for (const row of report.rows) {
        const normalized = normalizeBalanceRow(
          row,
          report.coverageThrough
            ?? (() => { throw new Error('Relatório de saldo sem data de cobertura.'); })(),
        );
        if (normalized.uexCnpj !== cnpj) throw new Error('Relatório de saldo retornou CNPJ divergente da consulta.');
        balances.push({ ...normalized, schoolIneps });
      }
    }, {
      concurrency: 3,
      intervalCap: 6,
      intervalMs: 5_000,
      timeoutMs: 35_000,
      strict: true,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    results.forEach((result, index) => {
      if (result.status === 'rejected') {
        const { cnpj, month } = balanceTasks[index];
        failures.push({ kind: 'BALANCE', cnpj, month, error: errorText(result.reason) });
      }
    });
  }
  attendance.sort((left, right) => (
    left.schoolInep.localeCompare(right.schoolInep)
    || left.programName.localeCompare(right.programName, 'pt-BR')
    || left.destination.localeCompare(right.destination, 'pt-BR')
  ));
  accounting.sort((left, right) => (
    left.schoolInep.localeCompare(right.schoolInep)
    || left.programName.localeCompare(right.programName, 'pt-BR')
  ));
  registrations.sort((left, right) => left.schoolInep.localeCompare(right.schoolInep));
  accountOpenings.sort((left, right) => (
    left.schoolInep.localeCompare(right.schoolInep)
    || (left.programName ?? '').localeCompare(right.programName ?? '', 'pt-BR')
    || left.status.localeCompare(right.status, 'pt-BR')
  ));
  suspensions.sort((left, right) => (
    left.schoolInep.localeCompare(right.schoolInep)
    || (left.programName ?? '').localeCompare(right.programName ?? '', 'pt-BR')
    || left.suspensionType.localeCompare(right.suspensionType, 'pt-BR')
  ));
  balances.sort((left, right) => (
    (left.schoolIneps[0] ?? '').localeCompare(right.schoolIneps[0] ?? '')
    || left.coverageThrough.localeCompare(right.coverageThrough)
    || left.programName.localeCompare(right.programName, 'pt-BR')
    || left.account.localeCompare(right.account)
  ));
  failures.sort((left, right) => (
    (left.schoolInep ?? left.cnpj ?? '').localeCompare(right.schoolInep ?? right.cnpj ?? '')
    || (left.month ?? '').localeCompare(right.month ?? '')
    || left.kind.localeCompare(right.kind)
  ));

  options.signal?.throwIfAborted();
  return {
    attendance,
    ...(attendanceReleaseSchemaObserved ? { attendanceReleaseSchemaObserved, attendanceReleases: attendanceReleases.sort((a,b)=>a.schoolInep.localeCompare(b.schoolInep)||a.destination.localeCompare(b.destination)||a.releaseDate.localeCompare(b.releaseDate)||a.sourceUrl.localeCompare(b.sourceUrl)) } : {}),
    accounting,
    registrations,
    accountOpenings,
    suspensions,
    balances,
    failures,
    artifacts,
    balanceReferenceMonth,
    coverageThrough,
  };
}
