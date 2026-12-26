import { Buffer } from 'node:buffer';
import { describe, expect, it, vi } from 'vitest';
import {
  collectPddeInfoPublicPortfolio as collectPortfolio,
  type PublicPortfolioFetchReport,
} from '../../backend/application/collect-pddeinfo-public-portfolio';
import type {
  PddeInfoPublicReportKind,
  PddeInfoPublicReportResult,
} from '../../backend/adapters/pddeinfo-public-reports';

// O limite agora contabiliza cada relatório. Use o relógio virtual, mantendo
// os mesmos 5 segundos de janela e asserções de negócio sem diluir o teste.
async function collectPddeInfoPublicPortfolio(options: Parameters<typeof collectPortfolio>[0]) {
  vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout','setInterval','clearInterval','performance']});
  try {
    const result = collectPortfolio(options);
    await vi.runAllTimersAsync();
    return await result;
  } finally { vi.useRealTimers(); }
}
const schools = [
  { inep: '33069247', sme: '0410001', nome: 'EM EMA NEGRAO DE LIMA' },
  { inep: '33069433', sme: '0410003', nome: 'EM RUY BARBOSA' },
];

function report(
  kind: PddeInfoPublicReportKind,
  rows: Array<Record<string, string>>,
  coverageThrough: string | null = null,
): PddeInfoPublicReportResult {
  return {
    kind,
    headers: Object.keys(rows[0] ?? {}),
    rows,
    via: 'HTTP',
    sourceUrl: `https://example.test/${kind.toLowerCase()}`,
    queriedAt: '2026-08-15T23:00:00.000Z',
    html: '<html></html>',
    rawBytes: Buffer.from('<html></html>'),
    httpStatus: 200,
    responseBytes: 13,
    coverageThrough,
  };
}

function attendanceRow(inep: string) {
  return {
    Ano: '2026',
    'Código Escola': inep,
    'CNPJ Executora': '04.500.463/0001-73',
    'Nome Escola': schools.find((school) => school.inep === inep)?.nome ?? inep,
    Programa: 'PDDE',
    Destinação: 'PDDE Básico - 1ª Parcela',
    'Valor Custeio': '837,00',
    'Valor Capital': '3.348,00',
    'Valor Total': '4.185,00',
    'Data da Ord. de Pagamento': '04/08/2026',
  };
}

const balanceRow = {
  CNPJ: '04.500.463/0001-73',
  Banco: '001',
  Agência: '0249',
  Conta: '0000546402',
  'Saldo Conta': '0,00',
  'Saldo Fundos': '3.186,99',
  'Saldo Poupança': '0,00',
  'Saldo RDB/CDB': '0,00',
  'Descrição Programa FNDE': 'PDDE QUALIDADE',
};

const registrationRow = {
  Ano: '2026',
  'Código Escola': '33069247',
  Escola: 'EM EMA NEGRAO DE LIMA',
  Localização: 'Urbana',
  'CNPJ UEX': '04.500.463/0001-73',
  'Razão Social': 'CONSELHO ESCOLA COMUNIDADE',
  'Rede de Atendimento': 'PARTICULAR',
  'Mandato Dirigente': 'VIGENTE',
  'Data Fim do Mandato': '25/02/2028',
  'Data Atualização': '31/08/2026',
  'Hora Atualização': '10:15:00',
};

const accountOpeningRow = {
  Ano: '2026',
  'Código Escola': '33069247',
  Programa: 'PDDE',
  Banco: '001',
  Agência: '0249',
  Conta: '0000546402',
  Situação: 'Conta aberta',
};

const accountingRow = {
  Ano: '2026',
  Programa: 'PDDE',
  'Código da Escola': '33069247',
  'CNPJ da Executora': '04.500.463/0001-73',
  'Situação Prestação de Contas UEx': 'Aguardando',
  'Suspensão de Pagamento UEx': 'Não',
  'Valor Total Previsto': '4.185,00',
};

describe('collectPddeInfoPublicPortfolio', () => {
  it('deduplica saldo por CNPJ, usa o mês mais recente descoberto e isola falha por fonte', async () => {
    const balanceCalls: string[] = [];
    const fetchReport: PublicPortfolioFetchReport = async ({ filter }) => {
      if (filter.kind === 'ATTENDANCE') return report('ATTENDANCE', [attendanceRow(filter.inep)]);
      if (filter.kind === 'ACCOUNTING') {
        if (filter.inep === '33069433') throw new Error('fonte indisponível para teste');
        return report('ACCOUNTING', [accountingRow]);
      }
      if (filter.kind === 'REGISTRATION') {
        return report('REGISTRATION', [{ ...registrationRow, 'Código Escola': filter.inep }]);
      }
      if (filter.kind === 'ACCOUNT_OPENING') {
        return report('ACCOUNT_OPENING', [{ ...accountOpeningRow, 'Código Escola': filter.inep }]);
      }
      if (filter.kind === 'SUSPENSION') return report('SUSPENSION', []);
      if (filter.kind === 'BALANCE') {
        balanceCalls.push(filter.cnpj);
        expect(filter.month).toBe('06-2026');
        return report('BALANCE', [balanceRow], '2026-06-30');
      }
      throw new Error('relatório não esperado');
    };

    const result = await collectPddeInfoPublicPortfolio({
      schools,
      fiscalYear: 2026,
      fetchReport,
      discoverBalanceMonths: async () => ['06-2026', '05-2026'],
    });

    expect(result.attendance).toHaveLength(2);
    expect(result.accounting).toHaveLength(1);
    expect(result.registrations).toHaveLength(2);
    expect(result.accountOpenings).toHaveLength(2);
    expect(result.suspensions).toEqual([]);
    expect(result.balanceReferenceMonth).toBe('06-2026');
    expect(result.coverageThrough).toBe('2026-06-30');
    expect(balanceCalls).toEqual(['04500463000173']);
    expect(result.balances).toEqual([
      expect.objectContaining({
        uexCnpj: '04500463000173',
        schoolIneps: ['33069247', '33069433'],
        fundBalanceCents: 318699,
      }),
    ]);
    expect(result.failures).toEqual([
      expect.objectContaining({
        kind: 'ACCOUNTING',
        schoolInep: '33069433',
      }),
    ]);
  });

  it('consulta saldo pelo CNPJ mestre mesmo quando Atendimento falha', async () => {
    const balanceCalls: Array<{ cnpj: string; month: string }> = [];
    const fetchReport: PublicPortfolioFetchReport = async ({ filter }) => {
      if (filter.kind === 'ATTENDANCE') throw new Error('parser de atendimento indisponível');
      if (filter.kind === 'ACCOUNTING') return report('ACCOUNTING', []);
      if (filter.kind === 'REGISTRATION') return report('REGISTRATION', []);
      if (filter.kind === 'ACCOUNT_OPENING') return report('ACCOUNT_OPENING', []);
      if (filter.kind === 'SUSPENSION') return report('SUSPENSION', []);
      if (filter.kind === 'BALANCE') {
        balanceCalls.push({ cnpj: filter.cnpj, month: filter.month });
        return report('BALANCE', [balanceRow], '2026-08-31');
      }
      throw new Error('relatório não esperado');
    };

    const result = await collectPddeInfoPublicPortfolio({
      schools: [
        { ...schools[0], cnpj: '04.500.463/0001-73' },
        { ...schools[1], cnpj: '04.500.463/0001-73' },
      ],
      fiscalYear: 2026,
      fetchReport,
      discoverBalanceMonths: async () => ['08-2026'],
    });

    expect(balanceCalls).toEqual([{ cnpj: '04500463000173', month: '08-2026' }]);
    expect(result.balanceReferenceMonth).toBe('08-2026');
    expect(result.coverageThrough).toBe('2026-08-31');
    expect(result.balances).toEqual([
      expect.objectContaining({
        uexCnpj: '04500463000173',
        schoolIneps: ['33069247', '33069433'],
        fundBalanceCents: 318699,
      }),
    ]);
    expect(result.failures.filter((failure) => failure.kind === 'ATTENDANCE')).toHaveLength(2);
    expect(result.failures.find((failure) => failure.kind === 'BALANCE')).toBeUndefined();
  });

  it('não silencia ausência de identidade quando a fonte anuncia saldo', async () => {
    const fetchReport: PublicPortfolioFetchReport = async ({ filter }) => {
      if (filter.kind === 'ATTENDANCE') throw new Error('atendimento indisponível');
      if (filter.kind === 'ACCOUNTING') return report('ACCOUNTING', []);
      if (filter.kind === 'REGISTRATION') return report('REGISTRATION', []);
      if (filter.kind === 'ACCOUNT_OPENING') return report('ACCOUNT_OPENING', []);
      if (filter.kind === 'SUSPENSION') return report('SUSPENSION', []);
      throw new Error('saldo não deve ser chamado sem identidade');
    };

    const result = await collectPddeInfoPublicPortfolio({
      schools: [schools[0]],
      fiscalYear: 2026,
      fetchReport,
      discoverBalanceMonths: async () => ['08-2026'],
    });

    expect(result.balanceReferenceMonth).toBe('08-2026');
    expect(result.balances).toEqual([]);
    expect(result.failures).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'BALANCE_IDENTITY', month: '08-2026' }),
    ]));
  });

  it('prefere o lote municipal e evita consulta individual de atendimento quando a carteira está coberta', async () => {
    const attendanceCalls: string[] = [];
    const fetchReport: PublicPortfolioFetchReport = async ({ filter }) => {
      if (filter.kind === 'ATTENDANCE') {
        attendanceCalls.push(filter.inep);
        throw new Error('não deveria consultar atendimento individual');
      }
      if (filter.kind === 'ACCOUNTING') return report('ACCOUNTING', []);
      if (filter.kind === 'REGISTRATION') return report('REGISTRATION', []);
      if (filter.kind === 'ACCOUNT_OPENING') return report('ACCOUNT_OPENING', []);
      if (filter.kind === 'SUSPENSION') return report('SUSPENSION', []);
      throw new Error('saldo não deveria ser consultado');
    };

    const result = await collectPddeInfoPublicPortfolio({
      schools,
      fiscalYear: 2026,
      fetchReport,
      fetchBulkAttendance: async () => report('ATTENDANCE', [
        attendanceRow('33069247'),
        attendanceRow('33069433'),
        attendanceRow('33111111'),
      ]),
      discoverBalanceMonths: async () => [],
    });

    expect(attendanceCalls).toEqual([]);
    expect(result.attendance.map((item) => item.schoolInep).sort()).toEqual(['33069247', '33069433']);
    expect(result.artifacts).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'ATTENDANCE' }),
    ]));
    expect(result.failures.find((failure) => failure.kind === 'ATTENDANCE')).toBeUndefined();
  });

  it('não inventa mês de saldo quando a fonte não anuncia cobertura de 2026', async () => {
    const fetchReport: PublicPortfolioFetchReport = async ({ filter }) => {
      if (filter.kind === 'ATTENDANCE') return report('ATTENDANCE', [attendanceRow(filter.inep)]);
      if (filter.kind === 'ACCOUNTING') return report('ACCOUNTING', []);
      if (filter.kind === 'REGISTRATION') return report('REGISTRATION', []);
      if (filter.kind === 'ACCOUNT_OPENING') return report('ACCOUNT_OPENING', []);
      if (filter.kind === 'SUSPENSION') return report('SUSPENSION', []);
      throw new Error('saldo não deveria ser consultado');
    };

    const result = await collectPddeInfoPublicPortfolio({
      schools: [schools[0]],
      fiscalYear: 2026,
      fetchReport,
      discoverBalanceMonths: async () => [],
    });

    expect(result.balanceReferenceMonth).toBeNull();
    expect(result.coverageThrough).toBeNull();
    expect(result.balances).toEqual([]);
  });
});

describe('deadlines por relatório público e saldo',()=>{
  it('preserva resultados e bytes dos vizinhos, registra timeout com INEP/CNPJ/mês',async()=>{
    const activeByKind: string[]=[];
    let active=0,peak=0;
    const fetchReport:PublicPortfolioFetchReport=async({filter,signal})=>{
      active++;peak=Math.max(peak,active);activeByKind.push(filter.kind);
      try {
        if(filter.kind==='ACCOUNTING'||(filter.kind==='BALANCE'&&filter.month==='05-2026')){
          await new Promise<void>(resolve=>signal!.addEventListener('abort',()=>resolve(),{once:true}));
          await new Promise(resolve=>setTimeout(resolve,100));
          signal!.throwIfAborted();
        }
        if(filter.kind==='ATTENDANCE')return report('ATTENDANCE',[attendanceRow(filter.inep)]);
        if(filter.kind==='BALANCE')return report('BALANCE',[balanceRow],'2026-06-30');
        return report(filter.kind,[]);
      }finally{active--;}
    };
    const result=await collectPddeInfoPublicPortfolio({schools:[{...schools[0],cnpj:'04500463000173'}],fiscalYear:2026,fetchReport,balanceMode:'ALL_AVAILABLE_2026',discoverBalanceMonths:async()=>['06-2026','05-2026']});
    expect(result.failures).toEqual(expect.arrayContaining([
      expect.objectContaining({kind:'ACCOUNTING',schoolInep:schools[0].inep,error:expect.stringContaining('35000ms')}),
      expect.objectContaining({kind:'BALANCE',cnpj:'04500463000173',month:'05-2026',error:expect.stringContaining('35000ms')}),
    ]));
    expect(result.failures).toHaveLength(2);expect(result.attendance).toHaveLength(1);expect(result.balances).toHaveLength(1);
    expect(result.artifacts).toHaveLength(5);
    expect(result.coverageThrough).toBe('2026-06-30');
    expect(peak).toBeLessThanOrEqual(3);expect(active).toBe(0);expect(activeByKind).toHaveLength(7);
  });
  it('aborta coleta global sem iniciar consultas restantes ou descoberta de saldo',async()=>{
    const controller=new AbortController();const reason=new Error('cancelamento global');let started=0,active=0;
    const discover=vi.fn(async()=>[]);
    const fetchReport:PublicPortfolioFetchReport=async({signal})=>{
      started++;active++;
      if(started===1)setTimeout(()=>controller.abort(reason),5);
      await new Promise<void>(resolve=>signal!.addEventListener('abort',()=>resolve(),{once:true}));
      await new Promise(resolve=>setTimeout(resolve,10));
      active--;signal!.throwIfAborted();throw new Error('inalcançável');
    };
    // Registrar o handler de rejeição antes de avançar relógio virtual.
    vi.useFakeTimers({toFake:['Date','setTimeout','clearTimeout','setInterval','clearInterval','performance']});
    try{
      const result=collectPortfolio({schools,fiscalYear:2026,fetchReport,discoverBalanceMonths:discover,signal:controller.signal});
      const check=expect(result).rejects.toBe(reason);
      await vi.runAllTimersAsync();await check;
      expect(started).toBe(3);expect(active).toBe(0);expect(discover).not.toHaveBeenCalled();
    }finally{vi.useRealTimers();}
  });
});
it('simula 163 escolas e 11 competências com 2.608 tarefas e falhas controladas sem zumbis',async()=>{
  const portfolio=Array.from({length:163},(_,i)=>({inep:String(33000000+i),sme:String(410000+i).padStart(7,'0'),nome:'ESCOLA SIMULADA '+i,cnpj:String(4500000000000+i).padStart(14,'0')}));
  const months=Array.from({length:11},(_,i)=>String(i+1).padStart(2,'0')+'-2026');
  const calls:{key:string;phase:string;at:number}[]=[];
  let active=0,peak=0,expired=0;
  const fetchReport:PublicPortfolioFetchReport=async({filter,signal})=>{
    const key=JSON.stringify(filter);calls.push({key,phase:filter.kind==='BALANCE'?'balance':'school',at:Date.now()});
    const ordinal=calls.length;active++;peak=Math.max(peak,active);
    try{
      if(ordinal%251===0){
        await new Promise<void>(resolve=>signal!.addEventListener('abort',()=>resolve(),{once:true}));
        await new Promise(resolve=>setTimeout(resolve,30));expired++;
        signal!.throwIfAborted();
      }
      await new Promise(resolve=>setTimeout(resolve,5));
      return report(filter.kind,[],filter.kind==='BALANCE'?'2026-'+filter.month.slice(0,2)+'-01':null);
    }finally{active--;}
  };
  const result=await collectPddeInfoPublicPortfolio({schools:portfolio,fiscalYear:2026,balanceMode:'ALL_AVAILABLE_2026',discoverBalanceMonths:async()=>months,fetchReport});
  expect(calls).toHaveLength(163*5+163*11);expect(new Set(calls.map(c=>c.key)).size).toBe(calls.length);
  expect(active).toBe(0);expect(peak).toBe(3);expect(expired).toBe(10);
  expect(result.failures).toHaveLength(expired);expect(result.artifacts).toHaveLength(calls.length-expired);
  expect(result.failures.every(f=>f.error.includes('35000ms'))).toBe(true);
  // O limitador aplica seis inícios por janela móvel de 5 s, por fila.
  for(const phase of ['school','balance']){
    const times=calls.filter(c=>c.phase===phase).map(c=>c.at);
    let start=0;for(let end=0;end<times.length;end++){
      while(times[end]-times[start]>=5000)start++;
      expect(end-start+1).toBeLessThanOrEqual(6);
    }
  }
  expect(result.attendance).toEqual([]);expect(result.balances).toEqual([]);
});
it('guarda liberações explícitas sem duplicar a consulta nem inventar ordem',async()=>{
  const releases = ['33069247','33069433'].map((inep,index)=>{
    const {'Data da Ord. de Pagamento':_unused,...rest}=attendanceRow(inep);
    return {...rest,'Código Município IBGE':'3304557','Data de Liberação':index===0?'04/08/2026':'16/09/2026',Parcela:'1','Situação do Pagamento':'Pago'};
  });
  const fetchReport:PublicPortfolioFetchReport=async({filter})=>{
    if(filter.kind==='ATTENDANCE') return report('ATTENDANCE',releases.filter(r=>r['Código Escola']===filter.inep));
    return report(filter.kind,[]);
  };
  const result=await collectPddeInfoPublicPortfolio({schools,fiscalYear:2026,fetchReport,fetchBulkAttendance:async()=>report('ATTENDANCE',releases),discoverBalanceMonths:async()=>[]});
  expect(result.attendance).toHaveLength(0);
  expect(result.attendanceReleases?.map(x=>[x.schoolInep,x.releaseDate])).toEqual(expect.arrayContaining([['33069247','2026-08-04'],['33069433','2026-09-16']]));
  expect(result.attendanceReleases).toHaveLength(2); // authoritative bulk, no duplicate individual requery
  expect(result.failures.filter(x=>x.kind==='ATTENDANCE')).toHaveLength(0);
  expect(result.failures.filter(x=>x.kind==='ATTENDANCE_BULK')).toHaveLength(0);
});
it('recusa saldo de outro CNPJ e não atribui cadastros de outro INEP',async()=>{
  const fetchReport:PublicPortfolioFetchReport=async({filter})=>{
    if(filter.kind==='ATTENDANCE')return report('ATTENDANCE',[attendanceRow('33069433')]);
    if(filter.kind==='REGISTRATION')return report('REGISTRATION',[{...registrationRow,'Código Escola':'33069433'}]);
    if(filter.kind==='BALANCE')return report('BALANCE',[{...balanceRow,CNPJ:'12345678000190'}],'2026-06-30');
    return report(filter.kind,[]);
  };
  const result=await collectPddeInfoPublicPortfolio({schools:[{...schools[0],cnpj:'04500463000173'}],fiscalYear:2026,fetchReport,discoverBalanceMonths:async()=>['06-2026']});
  expect(result.attendance).toEqual([]);
  expect(result.registrations).toEqual([]);
  expect(result.balances).toEqual([]);
  expect(result.failures.map(x=>x.kind)).toEqual(expect.arrayContaining(['ATTENDANCE','REGISTRATION','BALANCE']));
});

it.each(['DATA DA ORD PAGAMENTO','Data da Ordem de Pagamento'])('conserva a data antiga explícita junto à liberação: %s',async(header)=>{
  const {'Data da Ord. de Pagamento':_removed,...rest}=attendanceRow(schools[0].inep);
  const row={...rest,[header]:'05/08/2026','Data de Liberação':'04/08/2026',Parcela:'1','Situação do Pagamento':'Pago'};
  const fetchReport:PublicPortfolioFetchReport=async({filter})=>report(filter.kind,filter.kind==='ATTENDANCE'?[row]:[]);
  const result=await collectPddeInfoPublicPortfolio({schools:[schools[0]],fiscalYear:2026,fetchReport,fetchBulkAttendance:async()=>report('ATTENDANCE',[row]),discoverBalanceMonths:async()=>[]});
  expect(result.attendanceReleases).toHaveLength(1);expect(result.attendanceReleases?.[0].releaseDate).toBe('2026-08-04');
  expect(result.attendance).toHaveLength(1);expect(result.attendance[0].paymentOrderDate).toBe('2026-08-05');
  expect(result.failures).toEqual([]);
});