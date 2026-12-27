import { describe, expect, it } from 'vitest';
import { validateCguReport, cguRecords } from '../../src/product/cgu-verification';
import type { HumanSchool } from '../../src/product/types';

const source={workflowRunId:52028649488,artifactId:17946155820,artifactName:'sigef-full-163-2026'};
const publishedAt='2026-12-27T00:53:32.796Z',digest='a'.repeat(64),day='2026-09-17';
const row={inep:'33069247',cnpj:'04500463000173',programCode:'02',action:'PDDE Básico',installment:'2ª Parcela',date:day,order:'024298',amountCents:418500,status:'MATCHED',evidence:{document:'153173152532026OB024298',listCode:'153173152532026LC501219',kind:'LIST',amountCents:418500}};
const school={school:{inep:row.inep,cnpj:'04.500.463/0001-73'},programs:[{programCode:row.programCode,name:row.action,installments:[{installment:row.installment,paymentInformedCents:row.amountCents,sigefPaymentDate:day,sigefOrderBank:row.order}]}]} as unknown as HumanSchool;
const schools={[row.inep]:school};
const report=()=>({schemaVersion:1,sourceId:'CGU_PUBLIC_DOCUMENTS',fiscalYear:2026,snapshot:{...source,publishedAt,snapshotDigest:digest},
 generatedAt:'2026-12-27T01:30:00Z',catalogueLastDate:'2026-12-16',catalogueError:null,summary:{expected:1,matched:1,matchedSchools:1,matchedAmountCents:418500,statusCounts:{MATCHED:1}},missingOrder:[],
 batches:[{date:day,url:'https://portaldatransparencia.gov.br/download-de-dados/despesas/20260917',checkedAt:'2026-12-27T01:30:00Z',status:'CHECKED',zipSha256:'b'.repeat(64),zipBytes:9230929,paymentRows:32736,finalRows:46051,records:[structuredClone(row)]}]});
describe('CGU documentary evidence bound to exact published snapshot',()=>{
 it('accepts exact match with separate source and verification',()=>{
  const result=validateCguReport(report(),source,publishedAt,digest,schools);
  expect(cguRecords(result)).toMatchObject([row]);
 });
 it('rejects stale run, wrong digest, absent digest and altered school fact',()=>{
  expect(()=>validateCguReport(report(),{...source,workflowRunId:1},publishedAt,digest,schools)).toThrow();
  expect(()=>validateCguReport(report(),source,publishedAt,'b'.repeat(64),schools)).toThrow();
  expect(()=>validateCguReport(report(),source,publishedAt,null,schools)).toThrow();
  const changed=report();changed.batches[0].records[0].amountCents=1;changed.batches[0].records[0].evidence.amountCents=1;changed.summary.matchedAmountCents=1;
  expect(()=>validateCguReport(changed,source,publishedAt,digest,schools)).toThrow();
 });
 it('rejects duplicate records, wrong batch URL, evidence on unmatched record and false summary',()=>{
  const duplicate=report();duplicate.batches[0].records.push(structuredClone(row));expect(()=>validateCguReport(duplicate,source,publishedAt,digest,schools)).toThrow();
  const unsafe=report();unsafe.batches[0].url='https://example.com/20260917';expect(()=>validateCguReport(unsafe,source,publishedAt,digest,schools)).toThrow();
  const negative=report();negative.batches[0].records[0].status='NOT_FOUND';expect(()=>validateCguReport(negative,source,publishedAt,digest,schools)).toThrow();
  const falseSummary=report();falseSummary.summary.matched=0;expect(()=>validateCguReport(falseSummary,source,publishedAt,digest,schools)).toThrow();
 });
});
