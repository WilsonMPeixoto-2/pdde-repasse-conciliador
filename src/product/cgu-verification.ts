import { z } from 'zod';
import type { HumanSchool } from './types';

const statusSchema = z.enum(['MATCHED','NOT_LISTED','NOT_FOUND','AMBIGUOUS','INCONCLUSIVE','MISSING_ORDER']);
const daySchema = z.string().regex(/^2026-\d{2}-\d{2}$/);
const shaSchema = z.string().regex(/^[a-f0-9]{64}$/);
const evidenceSchema = z.object({
  document: z.string().regex(/^\d+2026OB\d{6}$/),
  listCode: z.string().regex(/^\d+2026LC\d{6}$/).nullable(),
  kind: z.enum(['DIRECT','LIST']),
  amountCents: z.number().int().positive(),
}).strict().refine(e => e.kind==='LIST' ? e.listCode!==null : e.listCode===null);
const recordSchema = z.object({
  inep: z.string().regex(/^\d{8}$/), cnpj: z.string().regex(/^\d{14}$/),
  programCode: z.string(), action: z.string().min(1), installment: z.string().nullable(),
  date: daySchema.nullable(), order: z.string().regex(/^\d{6}$/).nullable(),
  amountCents: z.number().int().positive(), status: statusSchema,
  evidence: evidenceSchema.nullable(),
}).strict().refine(r => r.status==='MATCHED'
  ? r.evidence!==null && r.order!==null && r.date!==null
    && r.evidence.amountCents===r.amountCents && r.evidence.document.endsWith('2026OB'+r.order)
  : r.evidence===null);
const batchSchema = z.object({
  date: daySchema, url: z.string().url(), checkedAt: z.iso.datetime(),
  status: z.enum(['CHECKED','NOT_LISTED','INCONCLUSIVE']),
  zipSha256: shaSchema.nullable(), zipBytes: z.number().int().positive().nullable(),
  paymentRows: z.number().int().nonnegative().nullable(), finalRows: z.number().int().nonnegative().nullable(),
  error: z.string().nullable().optional(), records: z.array(recordSchema).min(1),
}).strict().refine(b => b.url === 'https://portaldatransparencia.gov.br/download-de-dados/despesas/'+b.date.replaceAll('-','')
  && b.records.every(r=>r.date===b.date && (b.status==='CHECKED'
    ? ['MATCHED','NOT_FOUND','AMBIGUOUS'].includes(r.status) : r.status===b.status))
  && (b.status==='CHECKED' ? b.zipSha256!==null && b.zipBytes!==null && b.paymentRows!==null && b.finalRows!==null : b.zipSha256===null));
export const cguReportSchema = z.object({
  schemaVersion: z.literal(1), sourceId: z.literal('CGU_PUBLIC_DOCUMENTS'), fiscalYear: z.literal(2026),
  snapshot: z.object({
    workflowRunId: z.number().int().positive(), artifactId: z.number().int().positive(),
    artifactName: z.literal('sigef-full-163-2026'), publishedAt: z.iso.datetime(), snapshotDigest: shaSchema,
  }).strict(),
  generatedAt: z.iso.datetime(), catalogueLastDate: z.string().nullable(), catalogueError: z.string().nullable(),
  summary: z.object({
    expected: z.number().int().positive(), matched: z.number().int().nonnegative(),
    matchedSchools: z.number().int().nonnegative(), matchedAmountCents: z.number().int().nonnegative(),
    statusCounts: z.record(z.string(),z.number().int().nonnegative()),
  }).strict(),
  missingOrder: z.array(recordSchema.refine(r=>r.status==='MISSING_ORDER'&&(!r.date||!r.order))),
  batches: z.array(batchSchema),
}).strict();
export type CguReport = z.infer<typeof cguReportSchema>;
export type CguRecord = z.infer<typeof recordSchema>;

export function cguRecords(report: CguReport): CguRecord[] {
  return [...report.missingOrder, ...report.batches.flatMap(b=>b.records)];
}

function key(r: Pick<CguRecord,'inep'|'cnpj'|'programCode'|'action'|'installment'|'date'|'order'|'amountCents'>): string {
  return JSON.stringify([r.inep,r.cnpj,r.programCode,r.action,r.installment,r.date,r.order,r.amountCents]);
}

export function validateCguReport(input: unknown, source: unknown, publishedAt: unknown, digest: string | null, schools: Record<string,HumanSchool>): CguReport {
  const report = cguReportSchema.parse(input);
  const actualSource = z.object({workflowRunId:z.number(),artifactId:z.number(),artifactName:z.string()}).parse(source);
  if(!digest || report.snapshot.snapshotDigest!==digest || report.snapshot.publishedAt!==publishedAt
    || report.snapshot.workflowRunId!==actualSource.workflowRunId || report.snapshot.artifactId!==actualSource.artifactId || report.snapshot.artifactName!==actualSource.artifactName) {
    throw new Error('A verificação CGU não corresponde ao retrato publicado.');
  }
  const expected = Object.entries(schools).flatMap(([inep,s])=>s.programs.flatMap(p=>p.installments.filter(r=>r.paymentInformedCents>0).map(r=>key({
    inep,cnpj:s.school.cnpj.replace(/\D/g,''),programCode:p.programCode??'',action:p.name,installment:r.installment,
    date:r.sigefPaymentDate??null,order:r.sigefOrderBank??null,amountCents:r.paymentInformedCents,
  }))));
  const records = cguRecords(report);
  const actual = records.map(key);
  const actualSet = new Set(actual);
  if(new Set(expected).size!==expected.length || actualSet.size!==actual.length || expected.length!==actual.length
    || !expected.every(k=>actualSet.has(k)) || new Set(report.batches.map(b=>b.date)).size!==report.batches.length) {
    throw new Error('Cobertura CGU divergente das liberações publicadas.');
  }
  const matched = records.filter(r=>r.status==='MATCHED');
  const counts=records.reduce<Record<string,number>>((c,r)=>{c[r.status]=(c[r.status]??0)+1;return c;},{});
  const summary=report.summary;
  if(summary.expected!==records.length||summary.matched!==matched.length||summary.matchedSchools!==new Set(matched.map(r=>r.inep)).size
    ||summary.matchedAmountCents!==matched.reduce((n,r)=>n+r.amountCents,0)
    ||Object.keys(counts).length!==Object.keys(summary.statusCounts).length||Object.entries(counts).some(([k,v])=>summary.statusCounts[k]!==v)) {
    throw new Error('Resumo CGU incompatível com os registros.');
  }
  return report;
}
