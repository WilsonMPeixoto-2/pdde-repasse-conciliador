#!/usr/bin/env node
import { mapAttendanceDestination } from '../backend/application/attendance-release-coverage';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';

import { fetchPddeInfoBulkAttendanceReport } from '../backend/adapters/pddeinfo-public-reports';
import {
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
  reason: 'NEW_OR_CHANGED_PAYMENT_ORDER' | 'NEW_OR_CHANGED_RELEASE';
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

function observationKnown(observation: AttendanceObservation, snapshot: PublishedSnapshot): boolean {
  const school = snapshot.schools?.[observation.schoolInep];
  const mapping = mapAttendanceDestination(observation);
  if(!school || !mapping) return false;
  const current = 'releaseDate' in observation;
  if(current && String(school.school?.cnpj??'').replace(/\D/g,'')!==observation.uexCnpj) return false;
  const facts=(school.programs??[]).filter(p=>normalized(p.name)===normalized(mapping.actionName)
    && (!p.programCode || p.programCode===mapping.programCode)).flatMap(p=>p.installments??[]);
  const matches=facts.filter(f=>f.installment===mapping.installmentLabel && f.paymentInformedCents===observation.totalCents
    && (current ? f.releaseDate===observation.releaseDate && f.breakdown?.paidCusteioCents===observation.costCents && f.breakdown?.paidCapitalCents===observation.capitalCents
    : f.paymentOrderDate===observation.paymentOrderDate));
  return matches.length===1;
}
export function compareAttendanceWithSnapshot(
  observations: readonly AttendanceObservation[],
  schools: readonly PortfolioSchool[],
  snapshot: PublishedSnapshot,
): AttendanceSentinelDelta[] {
  const schoolByInep = new Map(schools.map((school) => [school.inep, school]));

  return observations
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
        reason: 'releaseDate' in observation ? 'NEW_OR_CHANGED_RELEASE' as const : 'NEW_OR_CHANGED_PAYMENT_ORDER' as const,
      };
    })
    .sort((left, right) => (
      (left.releaseDate ?? left.paymentOrderDate ?? "").localeCompare(right.releaseDate ?? right.paymentOrderDate ?? "")
      || left.inep.localeCompare(right.inep)
      || normalized(left.destination).localeCompare(normalized(right.destination), 'pt-BR')
    ));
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
      programCode: '02',
      timeoutMs: 45_000,
    });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Falha ao adquirir exportação agregada do Atendimento PDDEInfo: ${detail}`, { cause });
  }
  const schoolIneps = new Set(schools.map((school) => school.inep));
  const observations = report.rows
    .map((row) => normalizeAttendanceReleaseRow(row) ?? normalizeAttendanceRow(row))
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
    deltas,
  };
}

async function main(): Promise<void> {
  const outputPath = resolve(process.argv[2] ?? 'artifacts/pddeinfo-attendance-sentinel.json');
  const result = await runAttendanceSentinel();
  await mkdir(dirname(outputPath), { recursive: true });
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
