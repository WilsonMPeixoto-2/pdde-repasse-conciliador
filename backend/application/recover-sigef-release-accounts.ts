import { mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { collectSigefPublicReleases, type SigefPublicReleaseCollection } from '../adapters/sigef-public-releases';
import { collectSigefPublicAccount, type SigefAccountResult, type SigefMovementClass } from '../adapters/sigef-public-statement';
import { canonicalAccount, canonicalCnpj, canonicalText } from '../core/normalization';
import { assessPaymentTemporalCoverage } from '../core/payment-temporal-coverage';
import { buildMonitoringSourceObservations, buildReleaseSourceObservation } from '../core/source-observation';
import type { BankAccount, SigefRelease } from '../core/schemas';
import { buildFiscalHumanView } from './build-fiscal-human-view';
import { buildMonitoringOperationalView } from './build-monitoring-operational-view';
import type { RunMonitoringResult } from './run-monitoring';

const CLASSIFICATIONS: SigefMovementClass[] = ['REPASSE_FNDE','APLICACAO_FINANCEIRA','RESGATE_APLICACAO','PAGAMENTO_TRANSFERENCIA','PAGAMENTO_CARTAO','RENDIMENTO_FINANCEIRO','ENTRADA_TERCEIRO','TARIFA_BANCARIA','ESTORNO_REVERSAO','MOVIMENTO_NAO_CLASSIFICADO'];
type RawMonitoring = RunMonitoringResult['raw'];
type RawSchool = RawMonitoring['schools'][number];
type RawRepasse = RawSchool['repasses'][number];
type RawAccount = RawSchool['accounts'][number];
type CollectSigefReleases = (input: { cnpj: string; programCode: string; fiscalYear: number; targetCnpjs?: string[]; signal?: AbortSignal }) => Promise<SigefPublicReleaseCollection>;
type CollectSigefAccount = (input: Parameters<typeof collectSigefPublicAccount>[0]) => Promise<SigefAccountResult>;

export interface SigefReleaseAccountRecovery {
  schoolInep: string; schoolCnpj: string; programCode: string; action: string; installment: string | null;
  amountCents: number; status: 'RECOVERED' | 'CONFIRMED' | 'ACCOUNT_MISMATCH' | 'NOT_FOUND' | 'AMBIGUOUS' | 'ERROR';
  account: BankAccount | null; paymentDate: string | null; orderBank: string | null; sourceUrl: string | null; error: string | null;
  /** Candidatos compatíveis preservados quando a associação não é única. */ candidates?: SigefRelease[];
}
export interface SigefReleaseQueryObservation {
  schoolInep: string; schoolCnpj: string; programCode: string; status: 'COMPLETE' | 'ERROR'; queriedAt: string;
  sourceUrl: string | null; route: 'modern' | 'legacy' | null; rawSha256: string | null; releases: SigefRelease[]; error: string | null;
}
export type MonitoringWithSigefReleaseAccounts = Omit<RunMonitoringResult, 'raw'> & { raw: RawMonitoring & { accountRecoveries: SigefReleaseAccountRecovery[]; releaseQueries: SigefReleaseQueryObservation[] } };
export interface RecoverSigefReleaseAccountsOptions { base: RunMonitoringResult; workspacePath: string; fiscalYear: 2026; signal?: AbortSignal; collectSigefReleases?: CollectSigefReleases; collectSigefAccount?: CollectSigefAccount; now?: () => string }

function emptyTotals(): Record<SigefMovementClass, number> { return Object.fromEntries(CLASSIFICATIONS.map((classification) => [classification, 0])) as Record<SigefMovementClass, number>; }
function safeSegment(value: string): string { return value.replace(/[^0-9A-Za-z._-]/g, '_'); }
async function mapConcurrent<T,R>(items: readonly T[], concurrency: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length); let cursor = 0;
  async function run(): Promise<void> { while (true) { const index = cursor; cursor += 1; if (index >= items.length) return; results[index] = await worker(items[index]); } }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => run())); return results;
}
function actionCode(programCode: string, action: string): string | null {
  const text = canonicalText(action);
  if (programCode === '02') { if (text.includes('PRIMEIRA INFANCIA')) return 'PDDE_PRIMEIRA_INFANCIA'; if (text.includes('PDDE BASICO') || text.includes('MANUTENCAO ESCOLAR')) return 'PDDE_BASICO'; }
  if (programCode === '0B') { if (text === 'EDUCACAO CONECTADA DESTINACAO 2024') return 'EDUCACAO_CONECTADA_2024'; if (text.includes('EDUCACAO CONECTADA')) return 'EDUCACAO_CONECTADA'; if (text.includes('ESCOLA E COMUNIDADE')) return 'ESCOLA_E_COMUNIDADE'; if (text.includes('ESCOLA DAS ADOLESCENCIAS')) return 'ESCOLA_DAS_ADOLESCENCIAS'; if (text.includes('CANTINHO DA LEITURA')) return 'CANTINHO_DA_LEITURA'; }
  if (programCode === '0A' && text === 'PDDE DIVERSIDADES EDUCACAO ESPECIAL') return 'PDDE_DIVERSIDADES_EDUCACAO_ESPECIAL';
  if (programCode === '0A' && (text.includes('PDDE SRM') || text.includes('SALA DE RECURSOS'))) return 'PDDE_SRM';
  if (programCode === 'Z9' && text.includes('EDUCACAO INTEGRAL')) return 'PDDE_EDUCACAO_INTEGRAL'; return null;
}
function installmentCode(value: string | null): string | null { const text = canonicalText(value ?? ''); if (/\bP1\b/.test(text)) return 'P1'; if (/\bP2\b/.test(text)) return 'P2'; if (/\b(?:1|PRIMEIRA) PARC(?:ELA)?\b/.test(text)) return '1'; if (/\b(?:2|SEGUNDA) PARC(?:ELA)?\b/.test(text)) return '2'; return null; }
// As consultas oficiais de 25/12/2026 demonstraram a grafia nominal P1
// no PDDEInfo e a parcela numérica 1 no SIGEF nestas ações verificadas.
// Não normalizar os códigos brutos nem tornar equivalentes outras parcelas.
function isObservedExplicitP1(repasse: RawRepasse): boolean {
  return canonicalText(repasse.installment ?? '') === 'P1'
    && ((repasse.programCode === '0B'
      && ['EDUCACAO CONECTADA', 'ESCOLA E COMUNIDADE', 'ESCOLA DAS ADOLESCENCIAS'].includes(canonicalText(repasse.action)))
      || (repasse.programCode === '0A' && canonicalText(repasse.action) === 'PDDE DIVERSIDADES EDUCACAO ESPECIAL'));
}
function compatibleInstallment(repasse: RawRepasse, release: SigefRelease, wantedInstallment: string | null): boolean {
  if (!isObservedExplicitP1(repasse)) {
    return !wantedInstallment || !release.installmentCode || release.installmentCode === wantedInstallment;
  }
  // Para P1 explícito destas ações, a ausência de parcela na fonte não
  // comprova identidade. Exige-se conta conhecida, ordem e data da liberação
  // SIGEF, além dos demais identificadores da consulta e do valor exato.
  if (!repasse.account) return false;
  return (release.installmentCode === 'P1' || release.installmentCode === '1')
    && canonicalAccount(release.destinationAccount) === canonicalAccount(repasse.account)
    && Boolean(release.orderBank.trim())
    && /^\d{4}-\d{2}-\d{2}$/.test(release.paymentDate);
}
function releaseCandidates(repasse: RawRepasse, releases: readonly SigefRelease[]): SigefRelease[] {
  const wantedAction = actionCode(repasse.programCode, repasse.action);
  const wantedInstallment = installmentCode(repasse.installment);
  const wantedAccount = repasse.account ? canonicalAccount(repasse.account) : null;
  return releases.filter((release) => (
    release.programCode === repasse.programCode
    && release.amountCents === repasse.pagoInformadoCents
    && (!wantedAction || release.actionCode === wantedAction)
    && compatibleInstallment(repasse, release, wantedInstallment)
    && (!wantedAccount || canonicalAccount(release.destinationAccount) === wantedAccount)
    && (!repasse.dataOrdem || release.paymentDate >= repasse.dataOrdem)
    && (wantedAction !== null || repasse.dataOrdem !== null)
  ));
}
function uniqueRelease(repasse: RawRepasse, releases: readonly SigefRelease[], groupRepasses: readonly RawRepasse[]): { status: 'RECOVERED'|'NOT_FOUND'|'AMBIGUOUS'; release: SigefRelease | null } {
  // A consulta oficial pode repetir fisicamente a mesma OB. A lista bruta
  // continua preservada; só colapsamos candidatos integralmente idênticos.
  // Divergências de data, conta, valor, parcela ou referência ficam ambíguas.
  const candidates = [...new Map(releaseCandidates(repasse, releases).map((candidate) => [
    JSON.stringify([candidate.id, candidate.schoolCnpj, candidate.fiscalYear, candidate.programCode,
      candidate.programName, candidate.actionCode, candidate.installmentCode, candidate.amountCents,
      candidate.paymentDate, candidate.orderBank, candidate.destinationAccount.bank,
      candidate.destinationAccount.agency, candidate.destinationAccount.number,
      candidate.sourceReference.source, candidate.sourceReference.url, candidate.sourceReference.rawProgram]),
    candidate,
  ])).values()];
  if (candidates.length === 1) {
    // Não reutilizar uma mesma ordem quando o candidato com o novo alias
    // também é compatível com outro repasse da mesma escola/programa.
    const candidate = candidates[0];
    const competing = groupRepasses.some((other) => other !== repasse
      && (isObservedExplicitP1(repasse) || isObservedExplicitP1(other))
      && releaseCandidates(other, [candidate]).length > 0);
    if (competing) return { status: 'AMBIGUOUS', release: null };
    return { status:'RECOVERED', release:candidate };
  }
  return { status: candidates.length === 0 ? 'NOT_FOUND' : 'AMBIGUOUS', release:null };
}
function accountKey(programCode: string, account: BankAccount): string { return `${programCode}|${canonicalAccount(account)}`; }
function repasseKey(input: { schoolInep:string; programCode:string; action:string; installment:string|null; amountCents:number; orderDate:string|null }): string { return [input.schoolInep,input.programCode,canonicalText(input.action),canonicalText(input.installment ?? ''),String(input.amountCents),input.orderDate ?? ''].join('|'); }
function needsReleaseEscalation(options: RecoverSigefReleaseAccountsOptions): Set<string> { return new Set(options.base.operational.repasses.filter((repasse) => repasse.amountPaidInformedCents > 0 && repasse.bankCreditStatus !== 'CREDITO_CONFIRMADO').map((repasse) => repasseKey({ schoolInep:repasse.school.inep, programCode:repasse.programCode, action:repasse.action, installment:repasse.installment, amountCents:repasse.amountPaidInformedCents, orderDate:repasse.orderDate }))); }
function recoveryPaymentDate(
  raw: RawMonitoring & { accountRecoveries: SigefReleaseAccountRecovery[] },
  schoolInep: string,
  repasse: RawRepasse,
): string | null {
  const matches = raw.accountRecoveries.filter((recovery) => (
    recovery.schoolInep === schoolInep
    && recovery.programCode === repasse.programCode
    && canonicalText(recovery.action) === canonicalText(repasse.action)
    && canonicalText(recovery.installment ?? '') === canonicalText(repasse.installment ?? '')
    && recovery.amountCents === repasse.pagoInformadoCents
    && (recovery.status === 'RECOVERED' || recovery.status === 'CONFIRMED')
    && recovery.paymentDate !== null
    && (!repasse.account || !recovery.account || canonicalAccount(recovery.account) === canonicalAccount(repasse.account))
  ));
  const dates = [...new Set(matches.map((recovery) => recovery.paymentDate).filter((date): date is string => date !== null))];
  return dates.length === 1 ? dates[0] : null;
}

function accountResult(input: { schoolInep:string; programCode:string; programLabel:string; account:BankAccount; statement:SigefAccountResult; fiscalYear:2026 }): RawAccount {
  const inYear = input.statement.movements.filter((movement) => movement.movementDate.startsWith(`${input.fiscalYear}-`)); const totals = emptyTotals(); for (const movement of inYear) totals[movement.classification] += movement.amountCents;
  return { inep:input.schoolInep, programCode:input.programCode, programLabel:input.programLabel, account:input.account, saldoPddeInfoCents:null, occurrence:null, status:input.statement.status, error:null, pagesFetched:input.statement.pagesFetched, declaredTotal:input.statement.declaredTotal, uniqueMovements:input.statement.movements.length, movementsInYear:inYear.length, coverageThrough:input.statement.coverageThrough, totals, movements:inYear } as RawAccount;
}
function failedAccountResult(input: { schoolInep:string; programCode:string; programLabel:string; account:BankAccount; error:string }): RawAccount { return { inep:input.schoolInep, programCode:input.programCode, programLabel:input.programLabel, account:input.account, saldoPddeInfoCents:null, occurrence:null, status:'ERROR', error:input.error, pagesFetched:0, declaredTotal:null, uniqueMovements:0, movementsInYear:0, coverageThrough:null, totals:emptyTotals(), movements:[] } as RawAccount; }
function recomputeRaw(raw: RawMonitoring & { accountRecoveries: SigefReleaseAccountRecovery[] }, releaseFailures:number): void {
  const accounts=raw.schools.flatMap((school)=>school.accounts); const repasses=raw.schools.flatMap((school)=>school.repasses); const totals=emptyTotals(); let historical=0,movementsInYear=0,balances=0,complete=0,partial=0,failed=0;
  for(const account of accounts){ for(const classification of CLASSIFICATIONS) totals[classification]+=account.totals[classification]??0; historical+=account.uniqueMovements; movementsInYear+=account.movementsInYear; balances+=account.saldoPddeInfoCents??0; if(account.status==='COMPLETE') complete+=1; else if(account.status==='PARTIAL') partial+=1; else failed+=1; }
  const paid=repasses.filter((repasse)=>repasse.pagoInformadoCents>0);
  raw.summary={...raw.summary,accounts:accounts.length,repassesProgramadosCents:repasses.reduce((sum,r)=>sum+r.programadoCents,0),repassesProgramadosNosItensPagosCents:paid.reduce((sum,r)=>sum+r.programadoCents,0),repassesPagosInformadosCents:repasses.reduce((sum,r)=>sum+r.pagoInformadoCents,0),creditosFndeLocalizadosCents:totals.REPASSE_FNDE,aplicacoesFinanceirasCents:totals.APLICACAO_FINANCEIRA,resgatesCents:totals.RESGATE_APLICACAO,pagamentosTransferenciasCents:totals.PAGAMENTO_TRANSFERENCIA+totals.PAGAMENTO_CARTAO,rendimentosCents:totals.RENDIMENTO_FINANCEIRO,entradasTerceirosCents:totals.ENTRADA_TERCEIRO,tarifasCents:totals.TARIFA_BANCARIA,estornosCents:totals.ESTORNO_REVERSAO,naoClassificadosCents:totals.MOVIMENTO_NAO_CLASSIFICADO,saldosPddeInfoCents:balances,movimentosHistoricosExtraidos:historical,movimentosDoExercicio:movementsInYear};
  const temporal=assessPaymentTemporalCoverage({payments:raw.schools.flatMap((school)=>school.repasses.map((repasse)=>({schoolInep:school.inep,programCode:repasse.programCode,account:repasse.account,amountPaidCents:repasse.pagoInformadoCents,paymentDate:repasse.dataOrdem??recoveryPaymentDate(raw,school.inep,repasse)}))),accounts:raw.schools.flatMap((school)=>school.accounts.map((account)=>({schoolInep:school.inep,programCode:account.programCode,account:account.account,coverageThrough:account.coverageThrough})))});
  raw.quality.paymentTemporalCoverage=temporal; raw.coverage={...raw.coverage,mappedAccountsAttempted:accounts.length,mappedAccountsComplete:complete,mappedAccountsPartial:partial,mappedAccountsFailed:failed,paymentTemporalCoverage:temporal}; raw.status=raw.status==='COMPLETE'&&releaseFailures===0&&partial===0&&failed===0?'COMPLETE':'PARTIAL'; if(raw.accountRecoveries.length>0&&!raw.sources.includes('SIGEF_LIBERACOES')) raw.sources.push('SIGEF_LIBERACOES');
}

export async function recoverSigefReleaseAccounts(options: RecoverSigefReleaseAccountsOptions): Promise<MonitoringWithSigefReleaseAccounts> {
  const releaseCollector=options.collectSigefReleases??collectSigefPublicReleases; const statementCollector=options.collectSigefAccount??collectSigefPublicAccount; const workspacePath=resolve(options.workspacePath); const raw=structuredClone(options.base.raw) as MonitoringWithSigefReleaseAccounts['raw']; raw.accountRecoveries=[]; raw.releaseQueries=[]; const now=options.now??(()=>new Date().toISOString()); const escalationKeys=needsReleaseEscalation(options);
  const groups:Array<{school:RawSchool;programCode:string;repasses:RawRepasse[]}>=[];
  for(const school of raw.schools){const pendingByProgram=new Map<string,RawRepasse[]>();for(const repasse of school.repasses){if(repasse.pagoInformadoCents<=0)continue;const key=repasseKey({schoolInep:school.inep,programCode:repasse.programCode,action:repasse.action,installment:repasse.installment,amountCents:repasse.pagoInformadoCents,orderDate:repasse.dataOrdem});if(!escalationKeys.has(key))continue;const list=pendingByProgram.get(repasse.programCode)??[];list.push(repasse);pendingByProgram.set(repasse.programCode,list);}for(const [programCode,repasses] of pendingByProgram)groups.push({school,programCode,repasses});}
  let releaseFailures=0;
  await mapConcurrent(groups,2,async(group)=>{options.signal?.throwIfAborted();let collection:SigefPublicReleaseCollection;try{collection=await releaseCollector({cnpj:canonicalCnpj(group.school.cnpj),programCode:group.programCode,fiscalYear:options.fiscalYear,targetCnpjs:[canonicalCnpj(group.school.cnpj)],...(options.signal?{signal:options.signal}:{})});const releasePath=join(workspacePath,'sigef',group.school.inep,group.programCode,'liberacoes.html');await mkdir(dirname(releasePath),{recursive:true});await writeFile(releasePath,collection.rawBytes);raw.releaseQueries.push({schoolInep:group.school.inep,schoolCnpj:canonicalCnpj(group.school.cnpj),programCode:group.programCode,status:'COMPLETE',queriedAt:collection.source.queriedAt,sourceUrl:collection.sourceUrl,route:collection.route??null,rawSha256:createHash('sha256').update(collection.rawBytes).digest('hex'),releases:collection.releases,error:null});}catch(cause){options.signal?.throwIfAborted();releaseFailures+=1;const error=cause instanceof Error?cause.message:String(cause);raw.releaseQueries.push({schoolInep:group.school.inep,schoolCnpj:canonicalCnpj(group.school.cnpj),programCode:group.programCode,status:'ERROR',queriedAt:now(),sourceUrl:null,route:null,rawSha256:null,releases:[],error});for(const repasse of group.repasses)raw.accountRecoveries.push({schoolInep:group.school.inep,schoolCnpj:canonicalCnpj(group.school.cnpj),programCode:group.programCode,action:repasse.action,installment:repasse.installment,amountCents:repasse.pagoInformadoCents,status:'ERROR',account:repasse.account?{...repasse.account}:null,paymentDate:null,orderBank:null,sourceUrl:null,error});return;}
    for(const repasse of group.repasses){const scopedReleases=collection.releases.filter((release)=>canonicalCnpj(release.schoolCnpj)===canonicalCnpj(group.school.cnpj)&&release.fiscalYear===options.fiscalYear);const match=uniqueRelease(repasse,scopedReleases,group.repasses);if(!match.release){raw.accountRecoveries.push({schoolInep:group.school.inep,schoolCnpj:canonicalCnpj(group.school.cnpj),programCode:group.programCode,action:repasse.action,installment:repasse.installment,amountCents:repasse.pagoInformadoCents,status:match.status,account:repasse.account?{...repasse.account}:null,paymentDate:null,orderBank:null,sourceUrl:collection.sourceUrl,error:null,candidates:releaseCandidates(repasse,scopedReleases)});continue;}const releasedAccount={...match.release.destinationAccount};let status:SigefReleaseAccountRecovery['status'];if(!repasse.account){repasse.account=releasedAccount;status='RECOVERED';}else if(canonicalAccount(repasse.account)===canonicalAccount(releasedAccount))status='CONFIRMED';else status='ACCOUNT_MISMATCH';raw.accountRecoveries.push({schoolInep:group.school.inep,schoolCnpj:canonicalCnpj(group.school.cnpj),programCode:group.programCode,action:repasse.action,installment:repasse.installment,amountCents:repasse.pagoInformadoCents,status,account:releasedAccount,paymentDate:match.release.paymentDate,orderBank:match.release.orderBank,sourceUrl:collection.sourceUrl,error:null});}
  });
  const accountTasks:Array<{school:RawSchool;programCode:string;programLabel:string;account:BankAccount;requiredThrough:string|null;replaceIndex:number}>=[];
  for(const school of raw.schools){
    const grouped=new Map<string,{programCode:string;programLabel:string;account:BankAccount;requiredThrough:string|null}>();
    const recoveries=raw.accountRecoveries.filter((item)=>item.schoolInep===school.inep&&(item.status==='RECOVERED'||item.status==='CONFIRMED')&&item.account);
    for(const item of recoveries){
      if(!item.account)continue;
      const key=accountKey(item.programCode,item.account);
      const current=grouped.get(key);
      const requiredThrough=[current?.requiredThrough??null,item.paymentDate].filter((date):date is string=>date!==null).sort().at(-1)??null;
      grouped.set(key,{programCode:item.programCode,programLabel:item.programCode==='02'?'PDDE':item.action,account:item.account,requiredThrough});
    }
    for(const item of grouped.values()){
      const replaceIndex=school.accounts.findIndex((account)=>accountKey(account.programCode,account.account)===accountKey(item.programCode,item.account));
      const existing=replaceIndex>=0?school.accounts[replaceIndex]:null;
      const needsNew=replaceIndex<0;
      const needsRefresh=Boolean(item.requiredThrough&&(!existing?.coverageThrough||existing.coverageThrough<item.requiredThrough));
      if(!needsNew&&!needsRefresh)continue;
      accountTasks.push({school,...item,replaceIndex});
    }
  }
  await mapConcurrent(accountTasks,2,async(task)=>{
    options.signal?.throwIfAborted();
    const rawDir=join(workspacePath,'sigef',task.school.inep,task.programCode,safeSegment(task.account.number));
    let result:RawAccount;
    try{
      const statement=await statementCollector({cnpj:canonicalCnpj(task.school.cnpj),programCode:task.programCode,account:task.account,startYear:options.fiscalYear,startMonth:1,maxPages:500,...(task.requiredThrough?{requiredThrough:task.requiredThrough}:{}),...(options.signal?{signal:options.signal}:{}),onPage:async(page)=>{await mkdir(rawDir,{recursive:true});await writeFile(join(rawDir,`page-${String(page.index).padStart(3,'0')}.html`),page.rawBytes);}});
      result=accountResult({schoolInep:task.school.inep,programCode:task.programCode,programLabel:task.programLabel,account:task.account,statement,fiscalYear:options.fiscalYear});
    }catch(cause){
      options.signal?.throwIfAborted();
      if(task.replaceIndex>=0)return;
      result=failedAccountResult({schoolInep:task.school.inep,programCode:task.programCode,programLabel:task.programLabel,account:task.account,error:cause instanceof Error?cause.message:String(cause)});
    }
    if(task.replaceIndex>=0)task.school.accounts[task.replaceIndex]=result;
    else task.school.accounts.push(result);
  });
  recomputeRaw(raw,releaseFailures);const collectedAt=now();raw.sourceObservations=buildMonitoringSourceObservations({generatedAt:collectedAt,pddeInfo:{collected:raw.schools.length,failures:raw.coverage.pddeInfoFailures.length,queriedAt:raw.schools.map((school)=>school.pddeInfo?.queriedAt).filter((date):date is string=>!!date)},sigef:raw.schools.flatMap((school)=>school.accounts)});
  if(raw.releaseQueries.length>0){const count=(status:SigefReleaseAccountRecovery['status'])=>raw.accountRecoveries.filter((item)=>item.status===status).length;raw.sourceObservations.push(buildReleaseSourceObservation({collectedAt:raw.releaseQueries.map((query)=>query.queriedAt).sort().at(-1)??collectedAt,paymentDates:raw.releaseQueries.flatMap((query)=>query.releases.map((release)=>release.paymentDate)),metrics:{queriesAttempted:raw.releaseQueries.length,queriesSucceeded:raw.releaseQueries.length-releaseFailures,queriesFailed:releaseFailures,releaseRows:raw.releaseQueries.reduce((sum,query)=>sum+query.releases.length,0),releaseMatches:count('RECOVERED')+count('CONFIRMED')+count('ACCOUNT_MISMATCH'),recoveredAccounts:count('RECOVERED'),confirmedAccounts:count('CONFIRMED'),accountMismatches:count('ACCOUNT_MISMATCH'),ambiguousMatches:count('AMBIGUOUS'),notFound:count('NOT_FOUND'),errors:count('ERROR')}}));}
  const operational=buildMonitoringOperationalView(raw);const fiscal=buildFiscalHumanView(raw);return {status:raw.status,raw,operational,fiscal,paths:options.base.paths};
}
