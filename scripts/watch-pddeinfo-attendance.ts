#!/usr/bin/env node
import { mapAttendanceDestination } from '../backend/application/attendance-release-coverage';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { fetchPddeInfoBulkAttendanceReport } from '../backend/adapters/pddeinfo-public-reports';
import {
  explicitAttendanceOrderValue,
  normalizeAttendanceRow,
  normalizeAttendanceReleaseRow,
  type PddeInfoAttendanceReleaseObservation,
  type PddeInfoAttendanceObservation,
} from '../backend/adapters/pddeinfo-public-report-normalizer';

type AttendanceObservation = PddeInfoAttendanceObservation | PddeInfoAttendanceReleaseObservation;
interface PortfolioSchool {
  inep: string;
  sme: string;
  nome: string;
}

interface PublishedInstallment {
  installment?: string | null;
  programmedCents?: number | null;
  paymentInformedCents?: number | null;
  paymentInformedDate?: string | null;
  paymentOrderDate?: string | null;
  releaseDate?: string | null;
  breakdown?: {paidCusteioCents?:number|null;paidCapitalCents?:number|null}|null;
}

interface PublishedSchool {
  fiscalYear?: number;
  sourceCoverage?: Array<{dataset:string;status:string;detail:string}>;
  school?: {
    inep?: string;
    sme?: string;
    name?: string;
    cnpj?: string;
  };
  programs?: Array<{
    name?: string | null;
    programCode?: string;
    installments?: PublishedInstallment[];
  }>;
}

interface PublishedSnapshot {
  publishedAt?: string;
  source?: {
    workflowRunId?: number;
    artifactId?: number;
  };
  schools?: Record<string, PublishedSchool>;
}

interface PublishedManifest {
  publishedAt: string;
  parts: string[];
  source: {
    workflowRunId: number;
    artifactId: number;
  };
}

export interface AttendanceSentinelDelta {
  inep: string;
  sme: string | null;
  schoolName: string;
  programName: string;
  destination: string;
  totalCents: number;
  paymentOrderDate: string | null;
  releaseDate?: string | null;
  breakdown?: {paidCusteioCents?:number|null;paidCapitalCents?:number|null}|null;
  reason: 'NEW_OR_CHANGED_PAYMENT_ORDER' | 'NEW_OR_CHANGED_RELEASE' | 'MISSING_PUBLISHED_RELEASE' | 'MISSING_PUBLISHED_PAYMENT_ORDER';
}

export interface AttendanceSentinelResult {
  checkedAt: string;
  snapshotPublishedAt: string;
  snapshotWorkflowRunId: number;
  snapshotArtifactId: number;
  schoolsChecked: number;
  attendanceObservations: number;
  sourceUrl: string;
  responseBytes: number;
  platformVersion: string | null;
  deltaCount: number;
  changeFingerprint: string;
  sourcePrograms: string[];
  deltas: AttendanceSentinelDelta[];
}

function normalized(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[–—]/g, '-')
    .replace(/[^A-Z0-9]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

function observationKind(observation: AttendanceObservation): 'RELEASE' | 'ORDER' {
  return 'releaseDate' in observation ? 'RELEASE' : 'ORDER';
}
function identity(schoolInep:string, programCode:string, name:string|null|undefined, installment:string|null|undefined, kind:string): string {
  return JSON.stringify([schoolInep,programCode,normalized(name),installment??null,kind]);
}
function observationIdentity(observation: AttendanceObservation): string | null {
  const mapping = mapAttendanceDestination(observation);
  return mapping ? identity(observation.schoolInep,mapping.programCode,mapping.actionName,mapping.installmentLabel,observationKind(observation)) : null;
}
function observationKnown(observation: AttendanceObservation, snapshot: PublishedSnapshot): boolean {
  const school = snapshot.schools?.[observation.schoolInep];
  const mapping = mapAttendanceDestination(observation);
  if(!school || !mapping) return false;
  const current = 'releaseDate' in observation;
  const cnpj = String(school.school?.cnpj??'').replace(/\D/g,'');
  if((current || cnpj) && cnpj!==observation.uexCnpj) return false;
  if(current && normalized(observation.sourcePaymentStatus)!=='PAGO') return false;
  const facts=(school.programs??[]).filter(p=>normalized(p.name)===normalized(mapping.actionName)
    && (!p.programCode || p.programCode===mapping.programCode)).flatMap(p=>p.installments??[]);
  const matches=facts.filter(f=>f.installment===mapping.installmentLabel && f.paymentInformedCents===observation.totalCents
    && (current ? f.releaseDate===observation.releaseDate && f.breakdown?.paidCusteioCents===observation.costCents && f.breakdown?.paidCapitalCents===observation.capitalCents
    : f.paymentOrderDate===observation.paymentOrderDate &&
      (f.breakdown?.paidCusteioCents == null || f.breakdown.paidCusteioCents===observation.costCents) &&
      (f.breakdown?.paidCapitalCents == null || f.breakdown.paidCapitalCents===observation.capitalCents)));
  return matches.length===1;
}
export function compareAttendanceWithSnapshot(
  observations: readonly AttendanceObservation[],
  schools: readonly PortfolioSchool[],
  snapshot: PublishedSnapshot,
): AttendanceSentinelDelta[] {
  const schoolByInep = new Map(schools.map((school) => [school.inep, school]));
  const candidateIdentities = new Set(observations.map(observationIdentity).filter(Boolean));
  const observedKinds = new Set(observations.map(observationKind));
  const deltas: AttendanceSentinelDelta[] = observations
    .filter((observation) => !observationKnown(observation, snapshot))
    .map((observation) => {
      const school = schoolByInep.get(observation.schoolInep);
      return {
        inep: observation.schoolInep,
        sme: school?.sme ?? null,
        schoolName: school?.nome ?? observation.schoolName,
        programName: observation.programName,
        destination: observation.destination,
        totalCents: observation.totalCents,
        paymentOrderDate: 'paymentOrderDate' in observation ? observation.paymentOrderDate : null,
        ...('releaseDate' in observation ? {releaseDate:observation.releaseDate} : {}),
        breakdown: {paidCusteioCents: observation.costCents, paidCapitalCents: observation.capitalCents},
        reason: 'releaseDate' in observation ? 'NEW_OR_CHANGED_RELEASE' as const : 'NEW_OR_CHANGED_PAYMENT_ORDER' as const,
      };
    });
  // Reverse comparison is against explicit published evidence only, never payment dates inferred from SIGEF.
  // If the source stopped exposing a whole evidence type, do not mistake schema loss for row loss.
  for (const [inep, school] of schoolByInep) {
    const published = snapshot.schools?.[inep];
    for (const p of published?.programs ?? []) {
      if (!p.programCode || !p.name) continue;
      for (const f of p.installments ?? []) {
        if ((f.paymentInformedCents ?? 0) <= 0) continue;
        for (const kind of ['RELEASE','ORDER'] as const) {
          if (!observedKinds.has(kind)) continue;
          const date = kind === 'RELEASE' ? f.releaseDate : f.paymentOrderDate;
          if (!date || candidateIdentities.has(identity(inep,p.programCode,p.name,f.installment,kind))) continue;
          deltas.push({
            inep,sme:school.sme,schoolName:school.nome,programName:p.name,destination:[p.name,f.installment].filter(Boolean).join(' · '),
            totalCents:f.paymentInformedCents!, paymentOrderDate: kind==='ORDER'?date:null,
            ...(kind==='RELEASE'?{releaseDate:date}:{}),
            breakdown:f.breakdown??null,
            reason:kind==='RELEASE'?'MISSING_PUBLISHED_RELEASE':'MISSING_PUBLISHED_PAYMENT_ORDER',
          });
        }
      }
    }
  }
  return deltas.sort((left, right) => (
      (left.releaseDate ?? left.paymentOrderDate ?? "").localeCompare(right.releaseDate ?? right.paymentOrderDate ?? "")
      || left.inep.localeCompare(right.inep)
      || normalized(left.destination).localeCompare(normalized(right.destination), 'pt-BR')
      || left.reason.localeCompare(right.reason)
  ));
}

/** Refuse to present a partial response as a consistent all-program comparison. */
export function validateAttendanceCoverage(observations: readonly AttendanceObservation[], schools: readonly PortfolioSchool[], snapshot: PublishedSnapshot): void {
  const expected = new Set(schools.map(s=>s.inep));
  const published = snapshot.schools ?? {};
  if (expected.size!==schools.length || Object.keys(published).length!==expected.size || [...expected].some(inep=>!published[inep])) {
    throw new Error('Baseline incompleto ou fora da carteira; comparação financeira bloqueada.');
  }
  const seen=new Set<string>();
  const covered=new Set<string>();
  for(const row of observations) {
    if(!expected.has(row.schoolInep)) throw new Error('Observação fora da carteira.');
    const baseline=published[row.schoolInep];
    if(baseline.fiscalYear!==2026 || baseline.school?.inep!==row.schoolInep || String(baseline.school?.cnpj??'').replace(/\D/g,'')!==row.uexCnpj) {
      throw new Error('Identidade/exercício da observação diverge do baseline: '+row.schoolInep);
    }
    if ('releaseDate' in row && normalized(row.sourcePaymentStatus)!=='PAGO') throw new Error('Exportação de pagos retornou situação divergente.');
    const key=observationIdentity(row);
    // Unmapped new program is a novelty, never silently discarded. Duplicate exact identity is ambiguous.
    const rowKey=key??JSON.stringify([row.schoolInep,row.programName,row.destination,observationKind(row),'sourceInstallment' in row?row.sourceInstallment:null]);
    if(seen.has(rowKey)) throw new Error('Identidade de repasse ambígua: '+rowKey);
    seen.add(rowKey); covered.add(row.schoolInep);
  }
  const missing=schools.filter(s=>!covered.has(s.inep));
  if(missing.length) throw new Error('Exportação agregada do PDDEInfo não cobriu '+missing.length+'/'+schools.length+' UEs: '+missing.slice(0,10).map(s=>s.inep).join(', '));
  const kinds=new Set(observations.map(observationKind));
  if(!kinds.has('RELEASE') && Object.values(published).some(s=>s.programs?.some(p=>p.installments?.some(f=>f.releaseDate)))) {
    throw new Error('Campo Data de Liberação deixou de produzir observações; cobertura inconclusiva.');
  }
  if(!kinds.has('ORDER') && Object.values(published).some(s=>s.programs?.some(p=>p.installments?.some(f=>f.paymentOrderDate)))) {
    throw new Error('Campo Data da Ordem deixou de produzir observações; cobertura inconclusiva.');
  }
}

async function loadSchools(): Promise<PortfolioSchool[]> {
  const raw = JSON.parse(await readFile(resolve('backend/schools4cre.json'), 'utf8')) as {
    schools?: PortfolioSchool[];
  };
  const schools = raw.schools ?? [];
  if (schools.length !== 163) {
    throw new Error(`Carteira do sentinela deve conter 163 escolas; recebeu ${schools.length}.`);
  }
  return schools;
}

async function loadPublishedSnapshot(): Promise<{
  manifest: PublishedManifest;
  snapshot: PublishedSnapshot;
}> {
  const manifestPath = resolve('public/data/pdde-2026-snapshot.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as PublishedManifest;
  if (!Array.isArray(manifest.parts) || manifest.parts.length === 0) {
    throw new Error('Manifesto publicado não contém partes do snapshot.');
  }

  const encodedParts = await Promise.all(
    manifest.parts.map(async (part) => {
      const file = resolve('public/data', basename(part));
      return readFile(file, 'utf8');
    }),
  );
  const compressed = Buffer.from(encodedParts.join('').replace(/\s+/g, ''), 'base64');
  const snapshot = JSON.parse(gunzipSync(compressed).toString('utf8')) as PublishedSnapshot;

  if (
    snapshot.publishedAt !== manifest.publishedAt
    || snapshot.source?.workflowRunId !== manifest.source.workflowRunId
    || snapshot.source?.artifactId !== manifest.source.artifactId
  ) {
    throw new Error('Snapshot publicado diverge do manifesto usado pelo sentinela.');
  }

  return { manifest, snapshot };
}

async function fetchPddeInfoPlatformVersion(): Promise<string | null> {
  try {
    const response = await fetch('https://webservice.fnde.gov.br/pddeinfo/', {
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; 4CRE-PDDEInfo-Version-Probe/0.8)',
        Accept: 'text/html,application/xhtml+xml',
        'Cache-Control': 'no-cache, no-store, max-age=0',
        Pragma: 'no-cache',
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    const html = new TextDecoder('windows-1252').decode(bytes);
    const match = html.match(/PDDE\s*Info\s+(\d{2}\.\d{2}\.\d{4}#[0-9a-f]+)/i)
      ?? html.match(/Vers(?:a|ã)o:\s*([^<\r\n]+)/i);
    return match?.[1]?.trim() ?? null;
  } catch {
    return null;
  }
}

async function collectAttendance(
  schools: readonly PortfolioSchool[],
): Promise<{
  observations: AttendanceObservation[];
  sourceUrl: string;
  responseBytes: number;
}> {
  let report;
  try {
    report = await fetchPddeInfoBulkAttendanceReport({
      fiscalYear: 2026,
      uf: 'RJ',
      municipalityFndeCode: '330455',
      administrationSphere: 2,
      timeoutMs: 45_000,
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Falha ao adquirir exportação agregada do Atendimento PDDEInfo: ${detail}`, { cause });
  }
  const schoolIneps = new Set(schools.map((school) => school.inep));
  const observations = report.rows
    .flatMap((row): AttendanceObservation[] => {
      const release=normalizeAttendanceReleaseRow(row);
      const order=explicitAttendanceOrderValue(row);
      return release ? [release,...(order?[normalizeAttendanceRow(row)]:[])] : [normalizeAttendanceRow(row)];
    })
    .filter((row) => schoolIneps.has(row.schoolInep))
    .sort((left, right) => (
      left.schoolInep.localeCompare(right.schoolInep)
      || ("releaseDate" in left ? left.releaseDate : left.paymentOrderDate).localeCompare("releaseDate" in right ? right.releaseDate : right.paymentOrderDate)
      || normalized(left.destination).localeCompare(normalized(right.destination), 'pt-BR')
    ));

  const coveredIneps = new Set(observations.map((row) => row.schoolInep));
  const missing = schools.filter((school) => !coveredIneps.has(school.inep));
  if (missing.length > 0) {
    throw new Error(
      `Exportação agregada do PDDEInfo não cobriu ${missing.length}/163 UEs da carteira: `
      + missing.slice(0, 10).map((school) => school.inep).join(', '),
    );
  }

  return {
    observations,
    sourceUrl: report.sourceUrl,
    responseBytes: report.responseBytes,
  };
}

export async function runAttendanceSentinel(): Promise<AttendanceSentinelResult> {
  const [schools, published, platformVersion] = await Promise.all([
    loadSchools(),
    loadPublishedSnapshot(),
    fetchPddeInfoPlatformVersion(),
  ]);
  const attendance = await collectAttendance(schools);
  validateAttendanceCoverage(attendance.observations, schools, published.snapshot);
  const deltas = compareAttendanceWithSnapshot(
    attendance.observations,
    schools,
    published.snapshot,
  );

  return {
    checkedAt: new Date().toISOString(),
    snapshotPublishedAt: published.manifest.publishedAt,
    snapshotWorkflowRunId: published.manifest.source.workflowRunId,
    snapshotArtifactId: published.manifest.source.artifactId,
    schoolsChecked: schools.length,
    attendanceObservations: attendance.observations.length,
    sourceUrl: attendance.sourceUrl,
    responseBytes: attendance.responseBytes,
    platformVersion,
    deltaCount: deltas.length,
    sourcePrograms: [...new Set(attendance.observations.map(row=>row.programName))].sort(),
    changeFingerprint: createHash('sha256').update(JSON.stringify({platformVersion,deltas})).digest('hex'),
    deltas,
  };
}

async function main(): Promise<void> {
  const outputPath = resolve(process.argv[2] ?? 'artifacts/pddeinfo-attendance-sentinel.json');
  await mkdir(dirname(outputPath), { recursive: true });
  let result: AttendanceSentinelResult;
  try {
    result = await runAttendanceSentinel();
  } catch (cause) {
    await writeFile(outputPath, JSON.stringify({checkedAt:new Date().toISOString(),status:'INCONCLUSIVE',error:cause instanceof Error ? cause.message : String(cause)},null,2)+'\n','utf8');
    throw cause;
  }
  await writeFile(outputPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({
    checkedAt: result.checkedAt,
    snapshotPublishedAt: result.snapshotPublishedAt,
    schoolsChecked: result.schoolsChecked,
    attendanceObservations: result.attendanceObservations,
    responseBytes: result.responseBytes,
    platformVersion: result.platformVersion,
    deltaCount: result.deltaCount,
    outputPath,
  }));
}

const invoked = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : null;
if (invoked === import.meta.url) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
