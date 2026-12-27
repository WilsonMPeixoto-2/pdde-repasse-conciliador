import { test,expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

// Deterministic UI fixture based on the checked-in snapshot, never sent to production.
const manifest=JSON.parse(readFileSync('public/data/pdde-2026-snapshot.json','utf8'));
const raw=gunzipSync(Buffer.from(manifest.parts.map((p:string)=>readFileSync('public'+p,'utf8')).join(''),'base64'));
const snap=JSON.parse(raw.toString('utf8'));
function fixture() {
  const groups=new Map<string,any[]>();
  const missingOrder:any[]=[];
  for(const [inep,s] of Object.entries<any>(snap.schools))for(const p of s.programs)for(const r of p.installments){
    if(r.paymentInformedCents<=0)continue;
    const record={inep,cnpj:s.school.cnpj.replace(/\D/g,''),programCode:p.programCode??'',action:p.name,installment:r.installment,
      date:r.sigefPaymentDate??null,order:r.sigefOrderBank??null,amountCents:r.paymentInformedCents,
      status:'NOT_LISTED',evidence:null};
    if(!record.date||!record.order){missingOrder.push({...record,status:'MISSING_ORDER'});continue;}
    if(!groups.has(record.date))groups.set(record.date,[]);
    groups.get(record.date)!.push(record);
  }
  const batches=[...groups].map(([date,records])=>({date,url:'https://portaldatransparencia.gov.br/download-de-dados/despesas/'+date.replaceAll('-',''),
    checkedAt:'2026-12-27T01:30:00Z',status:'NOT_LISTED',zipSha256:null,zipBytes:null,paymentRows:null,finalRows:null,records}));
  const count=batches.reduce((n,x)=>n+x.records.length,0);
  return {schemaVersion:1,sourceId:'CGU_PUBLIC_DOCUMENTS',fiscalYear:2026,snapshot:{...snap.source,publishedAt:snap.publishedAt,snapshotDigest:createHash('sha256').update(raw).digest('hex')},
    generatedAt:'2026-12-27T01:30:00Z',catalogueLastDate:null,catalogueError:null,summary:{expected:count+missingOrder.length,matched:0,matchedSchools:0,matchedAmountCents:0,
      statusCounts:{...(count?{NOT_LISTED:count}:{}),...(missingOrder.length?{MISSING_ORDER:missingOrder.length}:{})}},missingOrder,batches};
}
test('exibe dimensão documental separada e registros de uma escola',async({page})=>{
 const r=fixture();
 await page.route('**/data/pdde-2026-cgu-verification.json',route=>route.fulfill({json:r}));
 await page.goto('/cobertura');
 const panel=page.getByRole('region',{name:'Verificação documental do Portal da Transparência'});
 await expect(panel.getByRole('heading',{name:'Ordens bancárias verificadas'})).toBeVisible({timeout:20000});
 await expect(panel).toContainText('Não comprova crédito na conta, saldo ou rendimento');
 await expect(panel).toContainText('Data ainda não publicada');
 const record=r.batches[0].records[0];
 await page.goto('/unidades/'+record.inep);
 await expect(page.getByRole('region',{name:'Verificação documental do Portal da Transparência'})).toContainText(record.order,{timeout:20000});
});
test('relatório de versão diferente não é exibido junto ao retrato atual',async({page})=>{
 const stale=fixture();stale.snapshot.workflowRunId=1;
 await page.route('**/data/pdde-2026-cgu-verification.json',route=>route.fulfill({json:stale}));
 await page.goto('/cobertura');
 await expect(page.getByRole('heading',{name:'Cobertura das Fontes'})).toBeVisible({timeout:20000});
 await expect(page.getByRole('region',{name:'Verificação documental do Portal da Transparência'})).toHaveCount(0);
});
