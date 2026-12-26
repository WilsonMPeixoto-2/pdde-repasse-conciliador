import { canonicalCnpj, canonicalText } from '../core/normalization';
import { mapDestination } from '../adapters/pddeinfo-normalizer';
import type { FiscalSchoolView, FiscalInstallmentView } from './build-fiscal-human-view';
import type { PddeInfoPublicPortfolioResult } from './collect-pddeinfo-public-portfolio';

type Release = NonNullable<PddeInfoPublicPortfolioResult['attendanceReleases']>[number];
type Fact = {school: FiscalSchoolView['school']; programCode:string; action:string; installment:FiscalInstallmentView};

export function mapAttendanceDestination(row: Pick<Release,"programName"|"destination"> & {sourceInstallment?:string|null}) {
  const raw=row.programName+" / "+row.destination;
  const key=canonicalText(raw);
  const explicitSingleInstallment = ["PDDE QUALIDADE EDUCACAO CONECTADA 2026","PDDE QUALIDADE ESCOLA E COMUNIDADE 2026","PDDE QUALIDADE ESCOLA DAS ADOLESCENCIAS 2026","PDDE EQUIDADE PDDE DIVERSIDADES EDUCACAO ESPECIAL 2026"].includes(key);
  if(explicitSingleInstallment && row.sourceInstallment==="1") return mapDestination(raw+" P1");
  return mapDestination(raw);
}
export function releaseMatchesFact(row: Release, fact: Fact): boolean {
  const mapping = mapAttendanceDestination(row);
  const b = fact.installment.breakdown;
  return !!mapping && row.fiscalYear === 2026
    && row.schoolInep === fact.school.inep && canonicalCnpj(row.uexCnpj) === canonicalCnpj(fact.school.cnpj)
    && mapping.programCode === fact.programCode && canonicalText(mapping.actionName) === canonicalText(fact.action)
    && mapping.installmentLabel === fact.installment.installment
    && fact.installment.amountPaidInformedCents > 0
    && row.totalCents === fact.installment.amountPaidInformedCents
    && b?.paidCusteioCents != null && b?.paidCapitalCents != null
    && row.costCents === b.paidCusteioCents && row.capitalCents === b.paidCapitalCents
    && canonicalText(row.sourcePaymentStatus ?? '') === 'PAGO';
}

export function assessAttendanceReleaseCoverage(schools: readonly FiscalSchoolView[], rows: readonly Release[]) {
  const facts: Fact[] = schools.flatMap(s => s.repasses.flatMap(p => p.installments
    .filter(i => i.amountPaidInformedCents > 0)
    .map(installment => ({school:s.school,programCode:p.programCode,action:p.action,installment}))));
  const candidates = facts.map(f => rows.map((r,i)=>releaseMatchesFact(r,f)?i:-1).filter(i=>i>=0));
  const claims = new Map<number,number>();
  for(const list of candidates) for(const index of list) claims.set(index,(claims.get(index)??0)+1);
  const matched = new Map<FiscalInstallmentView,Release>();
  const failures: {inep:string;programCode:string;action:string;installment:string|null;reason:'MISSING'|'AMBIGUOUS'}[] = [];
  for(let i=0;i<facts.length;i++){
    const f=facts[i], list=candidates[i];
    if(list.length===1 && claims.get(list[0])===1) matched.set(f.installment,rows[list[0]]);
    else failures.push({inep:f.school.inep,programCode:f.programCode,action:f.action,installment:f.installment.installment,reason:list.length===0?'MISSING':'AMBIGUOUS'});
  }
  const unmatchedObservations=rows.length-matched.size;
  return {matched, summary:{expectedPaidRecords:facts.length,matchedRecords:matched.size,observations:rows.length,unmatchedObservations,failures,complete:failures.length===0&&unmatchedObservations===0}};
}