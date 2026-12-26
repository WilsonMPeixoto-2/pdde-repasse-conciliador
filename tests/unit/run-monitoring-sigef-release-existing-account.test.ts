import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { runFinancialIntelligenceMonitoring } from '../../backend/application/run-financial-intelligence-monitoring';

const temporaryPaths: string[] = [];
afterEach(async () => { await Promise.all(temporaryPaths.splice(0).map((path) => rm(path, { recursive: true, force: true }))); });
async function workspace(): Promise<string> { const path = await mkdtemp(join(tmpdir(), 'pdde-release-existing-account-')); temporaryPaths.push(path); return path; }
const school = { inep: '33069247', sme: '0410001', nome: 'ESCOLA A' };
const cnpj = '01872287000102';
const knownAccount = { bank: '001', agency: '0249', number: '0000555215' };
const rawSchoolWithAccount = {
  inep: school.inep, sme: school.sme, nome: school.nome, denominacaoFnde: 'ESCOLA A', uex: 'CONSELHO ESCOLA COMUNIDADE DA ESCOLA A', cnpj: '01.872.287/0001-02',
  accounts: [{ programa: 'PDDE', banco: knownAccount.bank, agencia: knownAccount.agency, conta: knownAccount.number, saldo: '0,00', ocorrencia: '' }],
  finance: [{ destinacao: 'PDDE / PDDE BÁSICO - 1ª PARCELA', devidoCusteio: '5.065,00', devidoCapital: '0,00', devidoTotal: '5.065,00', ajusteCusteio: '0,00', ajusteCapital: '0,00', ajusteTotal: '0,00', finalDevidoTotal: '5.065,00', pagoCusteio: '5.065,00', pagoCapital: '0,00', pagoTotal: '5.065,00', data: '05/08/2026' }],
  source: 'https://www.fnde.gov.br/pddeinfo/escola/33069247', sourceIdentity: { inep: school.inep, sme: school.sme, denominacao: 'ESCOLA A' },
};
const release = {
  id: 'SIGEF_LIBERACOES:01872287000102:2026:PDDE_BASICO:1:900001:506500', schoolCnpj: cnpj, fiscalYear: 2026, programCode: '02', programName: 'PDDE', actionCode: 'PDDE_BASICO', installmentCode: '1', amountCents: 506_500, paymentDate: '2026-08-05', orderBank: '900001', destinationAccount: knownAccount,
  sourceReference: { source: 'SIGEF_LIBERACOES', url: `https://www.fnde.gov.br/sigefweb/index.php/liberacoes/resultado-entidade/ano/2026/programa/02/cnpj/${cnpj}`, rawProgram: 'PDDE - 1ª parc. 2026' },
};

describe('escalonamento para SIGEF Liberações com conta já conhecida', () => {
  test('confirma OB sem confundir liberação com crédito bancário quando o extrato ainda não cobre toda a janela', async () => {
    const collectSigefAccount = vi.fn(async () => ({ status: 'COMPLETE' as const, pagesFetched: 1, declaredTotal: 0, movements: [], coverageThrough: '2026-08-18' }));
    const collectSigefReleases = vi.fn(async () => ({ query: { fiscalYear: 2026, programCode: '02' }, entity: { cnpj, name: 'CEC ESCOLA A', state: 'RJ', city: 'RIO DE JANEIRO' }, releases: [release], source: { source: 'SIGEF_LIBERACOES', status: 'available', queriedAt: '2026-08-18T13:00:00-03:00', coverageThrough: '2026-08-18' }, statistics: { releaseRows: 1, tables: 1 }, rawBytes: Buffer.from('<html>liberação</html>'), sourceUrl: release.sourceReference.url, route: 'modern' as const }));
    const result = await runFinancialIntelligenceMonitoring({
      schools: [school], workspacePath: await workspace(), fiscalYear: 2026, runId: 'release-existing-account-2026',
      collectPddeInfoSchool: vi.fn(async () => ({ school: rawSchoolWithAccount, queriedAt: '2026-08-18T13:00:00-03:00', rawBytes: Buffer.from('<html>pddeinfo</html>') })),
      collectSigefAccount, collectSigefReleases,
      collectPddeInfoPublicPortfolio: vi.fn(async () => ({ attendance: [], accounting: [], balances: [], artifacts: [], failures: [], balanceReferenceMonth: null, coverageThrough: null })),
      now: () => '2026-08-18T13:01:00-03:00',
    } as never) as any;
    expect(collectSigefAccount).toHaveBeenCalledTimes(1);
    expect(collectSigefReleases).toHaveBeenCalledTimes(1);
    expect(result.raw.accountRecoveries).toEqual([expect.objectContaining({ schoolInep: school.inep, programCode: '02', status: 'CONFIRMED', account: knownAccount, orderBank: '900001' })]);
    expect(result.operational.repasses[0]).toMatchObject({ account: knownAccount, bankCreditStatus: 'CONSULTA_INCONCLUSIVA', bankCreditAmountCents: null });
    expect(result.human.schools[0].programs[0].installments[0].note).toMatch(/Liberações.*OB 900001/i);
    expect(result.raw.sources).toContain('SIGEF_LIBERACOES');
  });
  test('reconsulta extrato até a data da Liberações quando a parcela não traz data própria no PDDEInfo', async () => {
    const rawSchoolWithoutPaymentDate = {
      ...rawSchoolWithAccount,
      finance: [{
        ...rawSchoolWithAccount.finance[0],
        destinacao: 'PDDE / PDDE BÁSICO - 2ª PARCELA',
        data: '',
      }],
    };
    const releaseSecond = {
      ...release,
      id: 'SIGEF_LIBERACOES:01872287000102:2026:PDDE_BASICO:2:024298:506500',
      installmentCode: '2',
      paymentDate: '2026-09-17',
      orderBank: '024298',
      sourceReference: {
        ...release.sourceReference,
        rawProgram: 'PDDE - Básico - 2ª parcela',
      },
    };
    const credit = {
      id: 'credito-segunda-parcela',
      schoolCnpj: cnpj,
      programCode: '02',
      operation: 'credit' as const,
      amountCents: 506_500,
      movementDate: '2026-09-18',
      account: knownAccount,
      document: '024298',
      history: 'ORDEM BANCARIA',
      classification: 'REPASSE_FNDE' as const,
      counterparty: {
        document: '00378257000181',
        name: 'FUNDO NACIONAL DE DESENVOLVIMENTO DA EDUCACAO',
        bank: '001',
        agency: '1607',
        account: '0997380845',
      },
      sourceUrl: 'https://www.fnde.gov.br/sigefweb/extrato',
    };
    const collectSigefAccount = vi.fn(async (input: { requiredThrough?: string }) => (
      input.requiredThrough
        ? { status: 'COMPLETE' as const, pagesFetched: 1, declaredTotal: 1, movements: [credit], coverageThrough: '2026-09-18' }
        : { status: 'COMPLETE' as const, pagesFetched: 1, declaredTotal: 0, movements: [], coverageThrough: '2026-05-03' }
    ));
    const collectSigefReleases = vi.fn(async () => ({
      query: { fiscalYear: 2026, programCode: '02' },
      entity: { cnpj, name: 'CEC ESCOLA A', state: 'RJ', city: 'RIO DE JANEIRO' },
      releases: [releaseSecond],
      source: { source: 'SIGEF_LIBERACOES', status: 'available', queriedAt: '2026-09-21T07:30:00-03:00', coverageThrough: '2026-09-17' },
      statistics: { releaseRows: 1, tables: 1 },
      rawBytes: Buffer.from('<html>liberação</html>'),
      sourceUrl: releaseSecond.sourceReference.url,
      route: 'modern' as const,
    }));

    const result = await runFinancialIntelligenceMonitoring({
      schools: [school], workspacePath: await workspace(), fiscalYear: 2026, runId: 'release-existing-account-second-installment-2026',
      collectPddeInfoSchool: vi.fn(async () => ({ school: rawSchoolWithoutPaymentDate, queriedAt: '2026-09-21T07:30:00-03:00', rawBytes: Buffer.from('<html>pddeinfo</html>') })),
      collectSigefAccount, collectSigefReleases,
      collectPddeInfoPublicPortfolio: vi.fn(async () => ({ attendance: [], accounting: [], balances: [], artifacts: [], failures: [], balanceReferenceMonth: null, coverageThrough: null })),
      now: () => '2026-09-21T07:31:00-03:00',
    } as never) as any;

    expect(collectSigefAccount).toHaveBeenCalledTimes(2);
    expect(collectSigefAccount).toHaveBeenLastCalledWith(expect.objectContaining({ requiredThrough: '2026-09-17' }));
    expect(result.raw.schools[0].repasses[0].dataOrdem).toBeNull();
    expect(result.raw.accountRecoveries[0]).toMatchObject({
      status: 'CONFIRMED',
      paymentDate: '2026-09-17',
      orderBank: '024298',
    });
    expect(result.operational.repasses[0]).toMatchObject({
      orderDate: null,
      bankCreditStatus: 'CREDITO_CONFIRMADO',
      bankCreditDate: '2026-09-18',
      bankCreditAmountCents: 506_500,
    });
    expect(result.raw.quality.paymentTemporalCoverage).toMatchObject({
      status: 'SUFFICIENT',
      sufficientCount: 1,
      unknownCount: 0,
    });
  });
});

describe('Qualidade: P1 nominal do PDDEInfo e parcela 1 do SIGEF', () => {
  const actions = [
    ['Educação Conectada', 'EDUCACAO_CONECTADA'],
    ['Escola e Comunidade', 'ESCOLA_E_COMUNIDADE'],
    ['Escola das Adolescências', 'ESCOLA_DAS_ADOLESCENCIAS'],
    ['PDDE Diversidades-Educação Especial', 'PDDE_DIVERSIDADES_EDUCACAO_ESPECIAL'],
  ] as const;
  async function runQuality(action: string, actionCode: string, overrides: Record<string, unknown>[] = [{}], known = true, competing = false) {
    const qualityAccount = {...knownAccount};
    const equity = actionCode === 'PDDE_DIVERSIDADES_EDUCACAO_ESPECIAL';
    const programCode = equity ? '0A' : '0B';
    const programName = equity ? 'PDDE Equidade' : 'PDDE Qualidade';
    const rawProgram = equity ? 'PDDE EQUIDADE' : 'PDDE QUALIDADE';
    const raw = {...rawSchoolWithAccount,
      accounts: known ? [{...rawSchoolWithAccount.accounts[0],programa:rawProgram}] : [],
      finance: [{...rawSchoolWithAccount.finance[0],destinacao:rawProgram+' / '+action+' 2026 - P1',data:''}, ...(competing ? [{...rawSchoolWithAccount.finance[0],destinacao:rawProgram+' / '+action+' 2026',data:''}] : [])],
    };
    const releases = overrides.map(override=>({...release,programCode,programName,actionCode,installmentCode:'1',destinationAccount:qualityAccount,...override}));
    const collectSigefAccount = vi.fn(async () => ({status:'COMPLETE' as const,pagesFetched:1,declaredTotal:0,movements:[],coverageThrough:'2026-08-18'}));
    const result = await runFinancialIntelligenceMonitoring({
      schools:[school],workspacePath:await workspace(),fiscalYear:2026,runId:'quality-p1',
      collectPddeInfoSchool:vi.fn(async()=>({school:raw,queriedAt:'2026-08-18T13:00:00-03:00',rawBytes:Buffer.from('<html>pddeinfo</html>')})),
      collectSigefAccount,
      collectSigefReleases:vi.fn(async()=>({query:{fiscalYear:2026,programCode},entity:{cnpj,name:'CEC ESCOLA A',state:'RJ',city:'RIO DE JANEIRO'},releases,source:{source:'SIGEF_LIBERACOES',status:'available',queriedAt:'2026-08-18T13:00:00-03:00',coverageThrough:'2026-08-18'},statistics:{releaseRows:releases.length,tables:1},rawBytes:Buffer.from('<html>liberacoes</html>'),sourceUrl:release.sourceReference.url,route:'modern'})),
      collectPddeInfoPublicPortfolio:vi.fn(async()=>({attendance:[],accounting:[],balances:[],artifacts:[],failures:[],balanceReferenceMonth:null,coverageThrough:null})),
      now:()=> '2026-08-18T13:01:00-03:00',
    } as never) as any;
    return result;
  }
  test.each(actions)('confirma uma ordem única da ação %s sem rebatizar a parcela ou confundir crédito',async (action,code)=>{
    const result=await runQuality(action,code);
    expect(result.raw.accountRecoveries[0]).toMatchObject({status:'CONFIRMED',installment:'P1',paymentDate:'2026-08-05',orderBank:'900001'});
    expect(result.human.schools[0].programs[0].installments[0]).toMatchObject({paymentInformedDate:'2026-08-05',sigefPaymentDate:'2026-08-05',sigefOrderBank:'900001',paymentOrderDate:null});
    expect(result.raw.releaseQueries[0].releases[0].installmentCode).toBe('1');
    expect(result.raw.schools[0].repasses[0]).toMatchObject({installment:'P1',dataOrdem:null});
    expect(result.operational.repasses[0].bankCreditStatus).toBe('CONSULTA_INCONCLUSIVA');
  });
  test.each([
    {installmentCode:'2'},{installmentCode:'P2'},{installmentCode:null},{schoolCnpj:'00378257000181'},{fiscalYear:2025},
    {programCode:'02'},{actionCode:'ESCOLA_E_COMUNIDADE'},{amountCents:506_501},
    {destinationAccount:{...knownAccount,number:'999'}},{orderBank:''},
  ])('não promove evidência conflitante ou incompleta: %j',async override=>{
    const result=await runQuality(...actions[0],[override]);
    expect(result.raw.accountRecoveries[0]).toMatchObject({status:'NOT_FOUND',paymentDate:null,orderBank:null});
    expect(result.human.schools[0].programs[0].installments[0]).toMatchObject({sigefPaymentDate:null,sigefOrderBank:null,paymentOrderDate:null});
  });
  test('não promove equivalência de parcela sem conta previamente comprovada',async()=>{
    const result=await runQuality(...actions[0],[{}],false);
    expect(result.raw.accountRecoveries[0]).toMatchObject({status:'NOT_FOUND',paymentDate:null,orderBank:null});
    expect(result.human.schools[0].programs[0].installments[0]).toMatchObject({sigefPaymentDate:null,sigefOrderBank:null,paymentOrderDate:null});
  });
  test('não reutiliza a mesma ordem para rótulos P1 e sem parcela concorrentes',async()=>{
    const result=await runQuality(...actions[0],[{}],true,true);
    expect(result.raw.accountRecoveries).toHaveLength(2);
    expect(result.raw.accountRecoveries.map((r:any)=>r.status)).toEqual(['AMBIGUOUS','AMBIGUOUS']);
    expect(result.raw.accountRecoveries.every((r:any)=>r.paymentDate===null&&r.orderBank===null)).toBe(true);
  });
  test('recusa fonte simulada com data SIGEF inválida em vez de promovê-la',async()=>{
    await expect(runQuality(...actions[0],[{paymentDate:''}])).rejects.toThrow();
  });  test('colapsa somente linhas integralmente iguais da mesma OB sem apagar as evidências',async()=>{
    const result=await runQuality(...actions[0],[{},{}]);
    expect(result.raw.accountRecoveries[0]).toMatchObject({status:'CONFIRMED',orderBank:'900001'});
    expect(result.raw.releaseQueries[0].releases).toHaveLength(2);
  });
  test('mantém conflito quando a mesma referência tem datas divergentes',async()=>{
    const result=await runQuality(...actions[0],[{},{paymentDate:'2026-08-06'}]);
    expect(result.raw.accountRecoveries[0]).toMatchObject({status:'AMBIGUOUS',orderBank:null});
  });
  test('preserva ambas as ordens se são compatíveis, sem selecionar uma arbitrariamente',async()=>{
    const result=await runQuality(...actions[0],[{},{id:'outra-ob',orderBank:'900002'}]);
    expect(result.raw.accountRecoveries[0]).toMatchObject({status:'AMBIGUOUS',paymentDate:null,orderBank:null});
    expect(result.human.schools[0].programs[0].installments[0]).toMatchObject({sigefPaymentDate:null,sigefOrderBank:null,paymentOrderDate:null});
    expect(result.raw.accountRecoveries[0].candidates).toHaveLength(2);
  });
});