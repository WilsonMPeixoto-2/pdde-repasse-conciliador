import { describe, expect, it } from 'vitest';

import { compareAttendanceWithSnapshot } from '../../scripts/watch-pddeinfo-attendance';

const schools = [{
  inep: '33069247',
  sme: '0410001',
  nome: 'EM TESTE',
}];

const observation = {
  fiscalYear: 2026 as const,
  schoolInep: '33069247',
  uexCnpj: '04500463000173',
  schoolName: 'EM TESTE',
  programName: 'PDDE',
  destination: 'PDDE Básico - 2ª Parcela',
  studentCount: 100,
  costCents: 4000,
  capitalCents: 6000,
  totalCents: 10000,
  paymentOrderDate: '2026-09-17',
};

describe('sentinela financeiro do Atendimento FNDE', () => {
  it('não dispara quando valor e data da ordem já estão no snapshot', () => {
    const deltas = compareAttendanceWithSnapshot([observation], schools, {
      schools: {
        '33069247': {
          programs: [{
            name: 'PDDE Básico',
            installments: [{
              installment: '2ª Parcela',
              programmedCents: 10000,
              paymentInformedCents: 10000,
              paymentInformedDate: '2026-09-18',
              paymentOrderDate: '2026-09-17',
            }],
          }],
        },
      },
    });

    expect(deltas).toEqual([]);
  });

  it('dispara quando a fonte pública traz ordem/valor ausente do snapshot', () => {
    const deltas = compareAttendanceWithSnapshot([observation], schools, {
      schools: {
        '33069247': {
          programs: [{
            name: 'PDDE Básico',
            installments: [{
              installment: '2ª Parcela',
              programmedCents: 10000,
              paymentInformedCents: 0,
              paymentInformedDate: null,
              paymentOrderDate: null,
            }],
          }],
        },
      },
    });

    expect(deltas).toEqual([expect.objectContaining({
      inep: '33069247',
      sme: '0410001',
      totalCents: 10000,
      paymentOrderDate: '2026-09-17',
      reason: 'NEW_OR_CHANGED_PAYMENT_ORDER',
    })]);
  });
});

it('não confunde liberação com ordem ou pagamento SIGEF, e exige identidade e centavos',()=>{
 const {paymentOrderDate: _order,...base}=observation;
 const release={...base,releaseDate:'2026-09-16',sourceInstallment:'1',sourcePaymentStatus:'Pago'};
 const snapshot={schools:{'33069247':{school:{cnpj:observation.uexCnpj},programs:[{name:'PDDE Básico',programCode:'02',installments:[{installment:'2ª Parcela',paymentInformedCents:10000,paymentInformedDate:'2026-09-16',paymentOrderDate:'2026-09-16',breakdown:{paidCusteioCents:4000,paidCapitalCents:6000}}]}]}}};
 expect(compareAttendanceWithSnapshot([release],schools,snapshot)).toHaveLength(1);
 const fact=snapshot.schools['33069247'].programs[0].installments[0];
 expect(compareAttendanceWithSnapshot([release],schools,{schools:{'33069247':{...snapshot.schools['33069247'],programs:[{name:'PDDE Básico',programCode:'02',installments:[{...fact,releaseDate:'2026-09-16'}]}]}}})).toEqual([]);
});

it('detecta retirada de uma liberação de Qualidade sem confundir com nova ordem', () => {
  const {paymentOrderDate: _order,...base}=observation;
  const release={...base,releaseDate:'2026-09-16',sourceInstallment:'2',sourcePaymentStatus:'Pago'};
  const snapshot={schools:{'33069247':{school:{cnpj:observation.uexCnpj},programs:[
    {name:'PDDE Básico',programCode:'02',installments:[{installment:'2ª Parcela',paymentInformedCents:10000,releaseDate:release.releaseDate,breakdown:{paidCusteioCents:4000,paidCapitalCents:6000}}]},
    {name:'Educação Conectada',programCode:'0B',installments:[{installment:'P1',paymentInformedCents:389200,releaseDate:'2026-10-23',breakdown:{paidCusteioCents:189200,paidCapitalCents:200000}}]},
  ]}}};
  expect(compareAttendanceWithSnapshot([release],schools,snapshot)).toEqual([expect.objectContaining({
    programName:'Educação Conectada',reason:'MISSING_PUBLISHED_RELEASE',totalCents:389200,releaseDate:'2026-10-23'
  })]);
  const newRelease={...release, programName:'PDDE QUALIDADE',destination:'Educação Conectada 2026',sourceInstallment:'1',releaseDate:'2026-10-23',costCents:189200,capitalCents:200000,totalCents:389200};
  expect(compareAttendanceWithSnapshot([release,newRelease],schools,snapshot)).toEqual([]);
  expect(compareAttendanceWithSnapshot([release,{...newRelease,capitalCents:200100,totalCents:389300}],schools,snapshot)).toEqual([expect.objectContaining({reason:'NEW_OR_CHANGED_RELEASE',totalCents:389300})]);
});

it('bloqueia baseline incompleto e exportações incompletas ou ambíguas', async () => {
  const {validateAttendanceCoverage}=await import('../../scripts/watch-pddeinfo-attendance');
  const {paymentOrderDate: _order,...base}=observation;
  const release={...base,releaseDate:'2026-09-16',sourceInstallment:'2',sourcePaymentStatus:'Pago'};
  const snapshot={schools:{'33069247':{fiscalYear:2026,school:{inep:observation.schoolInep,cnpj:observation.uexCnpj},programs:[{name:'PDDE Básico',programCode:'02',installments:[{installment:'2ª Parcela',paymentInformedCents:10000,releaseDate:release.releaseDate}]}]}}};
  expect(()=>validateAttendanceCoverage([release],schools,snapshot)).not.toThrow();
  expect(()=>validateAttendanceCoverage([release],schools,{})).toThrow(/Baseline incompleto/);
  expect(()=>validateAttendanceCoverage([],schools,snapshot)).toThrow(/não cobriu/);
  expect(()=>validateAttendanceCoverage([release,release],schools,snapshot)).toThrow(/ambígua/);
  expect(()=>validateAttendanceCoverage([{...release,uexCnpj:'00000000000000'}],schools,snapshot)).toThrow(/Identidade/);
  expect(()=>validateAttendanceCoverage([{...release,sourcePaymentStatus:'Não pago'}],schools,snapshot)).toThrow(/situação divergente/);
  expect(()=>validateAttendanceCoverage([observation],schools,snapshot)).toThrow(/Liberação/);
});
