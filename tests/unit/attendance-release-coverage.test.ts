import { expect, test } from 'vitest';
import { assessAttendanceReleaseCoverage } from '../../backend/application/attendance-release-coverage';
import type {FiscalSchoolView} from '../../backend/application/build-fiscal-human-view';
const school = {inep:'33069247',sme:'0410001',name:'ESCOLA',cnpj:'04500463000173',uex:'CEC'};
const installment={installment:'P1',amountProgrammedCents:10000,amountPaidInformedCents:10000,breakdown:{programmedCusteioCents:4000,programmedCapitalCents:6000,adjustmentCusteioCents:0,adjustmentCapitalCents:0,paidCusteioCents:4000,paidCapitalCents:6000},pddeInfoDate:null,account:null,bankCredit:{presentationStatus:'CONSULTA_DA_CONTA_INCONCLUSIVA',technicalStatus:'CONSULTA_INCONCLUSIVA',date:null,amountCents:null,document:null},note:null} as const;
const fiscal=[{school,repasses:[{programCode:'0B',action:'Educação Conectada',installments:[installment]}],statements:[]}] satisfies FiscalSchoolView[];
const row={fiscalYear:2026 as const,schoolInep:school.inep,uexCnpj:school.cnpj,schoolName:school.name,programName:'PDDE QUALIDADE',destination:'Educação Conectada 2026',studentCount:100,costCents:4000,capitalCents:6000,totalCents:10000,releaseDate:'2026-09-30',sourceInstallment:'1',sourcePaymentStatus:'Pago',sourceUrl:'https://example.test',queriedAt:'2026-12-25T00:00:00Z'};
test('liberação comprovada por correspondência 1:1, sem preencher ordem ou crédito',()=>{
 const result=assessAttendanceReleaseCoverage(fiscal,[row]);
 expect(result.summary).toMatchObject({complete:true,expectedPaidRecords:1,matchedRecords:1,unmatchedObservations:0});
 expect(result.matched.get(installment)?.releaseDate).toBe('2026-09-30');
 expect(installment.pddeInfoDate).toBeNull();expect(installment.bankCredit.date).toBeNull();
});
test('recusa ausência, duplicação ou divergência sem esconder linhas excedentes',()=>{
 for(const rows of [[],[row,row],[{...row,uexCnpj:'12345678000190'}],[{...row,costCents:3999,capitalCents:6001}],[{...row,sourceInstallment:'2'}],[{...row,programName:'PDDE'}],[{...row,sourcePaymentStatus:'Pendente'}]]) {
  expect(assessAttendanceReleaseCoverage(fiscal,rows).summary.complete).toBe(false);
 }
 expect(assessAttendanceReleaseCoverage([{...fiscal[0],repasses:[{...fiscal[0].repasses[0],installments:[installment,{...installment}]}]}],[row]).summary.complete).toBe(false);
});