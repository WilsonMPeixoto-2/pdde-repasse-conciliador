import { describe, expect, it } from 'vitest';
import { buildHumanFinancialWorkbook } from '../../backend/report/human-financial-workbook';
import type { HumanFinancialPortfolioView } from '../../backend/application/build-human-financial-view';

const latestPosition = {
  referenceDate: '2026-06-30', checkingBalanceCents: 0,
  applications: { fundsCents: 318699, savingsCents: 0, rdbCdbCents: 0, totalCents: 318699 },
  totalReportedBalanceCents: 318699,
};

const view: HumanFinancialPortfolioView = {
  title: 'Inteligência Financeira PDDE | 4ª CRE',
  fiscalYear: 2026,
  referenceLabel: 'Posição financeira pública disponível até 30/06/2026',
  metrics: {
    schoolCount: 1,
    accountsTotal: 1,
    accountsWithPosition: 1,
    programmedCents: 418500,
    paymentInformedCents: 418500,
    creditLocatedCents: 418500,
    reportedBalanceCents: 318699,
    applicationsCents: 318699,
  },
  sources: [
    {
      name: 'PDDEInfo',
      information: 'Repasses informados, contas vinculadas, saldos e situação da prestação de contas.',
    },
    {
      name: 'SIGEF',
      information: 'Movimentações das contas e créditos compatíveis localizados no extrato.',
    },
  ],
  indicators: [{
    label: '1ª parcela com pagamento informado',
    count: 1,
    units: [{ sme: '0410001', name: 'EM EMA NEGRAO DE LIMA', inep: '33069247' }],
  }],
  schools: [{
    school: {
      inep: '33069247', sme: '0410001', name: 'EM EMA NEGRAO DE LIMA',
      uex: 'CONSELHO ESCOLA COMUNIDADE', cnpj: '04500463000173',
    },
    programs: [{
      name: 'PDDE / PDDE Básico',
      installments: [{
        installment: '1ª Parcela', programmedCents: 418500, paymentInformedCents: 418500,
        breakdown: {
          programmedCusteioCents: 83700, programmedCapitalCents: 334800,
          adjustmentCusteioCents: 0, adjustmentCapitalCents: 0,
          paidCusteioCents: 83700, paidCapitalCents: 334800,
        },
        paymentInformedDate: '2026-08-05', paymentOrderDate: '2026-08-04',
        releaseDate: '2026-08-03', sigefPaymentDate: '2026-08-05', sigefOrderBank: 'OB-SYNTHETIC',
        account: { bank: '001', agency: '0249', number: '0000546402' },
        creditEvidence: {
          status: 'Crédito compatível localizado no extrato SIGEF',
          date: '2026-08-05', amountCents: 418500, document: 'DOC123',
        },
        note: null,
      }],
    }],
    accounts: [{
      program: 'PDDE QUALIDADE', bank: '001', agency: '0249', account: '0000546402',
      occurrence: 'Conta ativa',
      positions: [latestPosition],
      latestPosition,
      movements: [{
        date: '2026-06-10', description: 'PAGAMENTO FORNECEDOR', document: '12345',
        category: 'Pagamento / transferência', creditCents: null, debitCents: 50000,
        counterparty: null,
      }],
      note: 'Saldo informado pelo FNDE com posição até 30/06/2026.',
    }],
    registration: {
      studentCount: 625,
      location: 'Urbana',
      uexName: 'CONSELHO ESCOLA COMUNIDADE',
      uexCnpj: '04500463000173',
      network: 'PARTICULAR',
      mandateStatus: 'VENCIDO',
      mandateStartDate: '2026-01-01',
      mandateEndDate: '2026-08-31',
      updatedDate: '2026-08-01',
      updatedTime: '10:00:00',
      phone: '21 999999999',
      registrationNote: 'Mandato do dirigente requer atualização.',
      uexAccountingNote: null,
      eexAdhesionNote: 'EEx aderiu ao PDDE neste exercício.',
      eexAccountingNote: null,
    },
    accountOpenings: [{
      program: 'PDDE QUALIDADE', status: 'Conta aberta', bank: '001', agency: '0249', account: '0000546402',
    }],
    suspensions: [],
    sourceCoverage: [
      { dataset: 'PDDEInfo · Cadastro', status: 'AVAILABLE', detail: 'Cadastro consultado.' },
      { dataset: 'SIGEF · Extrato', status: 'AVAILABLE', detail: 'Extrato consultado.' },
    ],
    accounting: [{
      program: 'PDDE', status: 'Aguardando análise', paymentSuspended: false,
      expectedTotalCents: 418500,
    }],
    followUp: ['Há informação cadastral ou de mandato que requer acompanhamento.'],
  }],
};

describe('Excel humano da inteligência financeira', () => {
  it('separa a informação em abas curtas e compreensíveis', () => {
    const workbook = buildHumanFinancialWorkbook(view);
    expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual([
      'Visão Geral',
      'Escolas',
      'Repasses',
      'Datas dos Repasses',
      'PDDE Básico',
      'Contas e Saldos',
      'Evolução Mensal',
      'Movimentações',
      'Cadastro e Habilitação',
      'Pendências e Suspensões',
      'Prestação de Contas',
      'Cobertura das Fontes',
    ]);
    const dates = workbook.getWorksheet('Datas dos Repasses')!;
    expect(dates.getCell('F4').value).toBe('03/08/2026');
    expect(dates.getCell('G4').value).toBe('04/08/2026');
    expect(dates.getCell('H4').value).toBe('05/08/2026');
    expect(dates.getCell('I4').value).toBe('OB-SYNTHETIC');
    for (const sheet of workbook.worksheets) {
      expect(sheet.columnCount).toBeLessThanOrEqual(25);
    }
  });

  it('faz indicadores apontarem para a lista nominal em vez de deixar números órfãos', () => {
    const workbook = buildHumanFinancialWorkbook(view);
    const overview = workbook.getWorksheet('Visão Geral');
    const followUp = workbook.getWorksheet('Pendências e Suspensões');
    expect(overview).toBeDefined();
    expect(followUp).toBeDefined();

    const hyperlinks: string[] = [];
    overview?.eachRow((row) => row.eachCell((cell) => {
      const value = cell.value;
      if (value && typeof value === 'object' && 'hyperlink' in value) {
        hyperlinks.push(String(value.hyperlink));
      }
    }));
    expect(hyperlinks.some((value) => value.includes('Pendências e Suspensões'))).toBe(true);

    const visibleFollowUp: string[] = [];
    followUp?.eachRow((row) => row.eachCell((cell) => visibleFollowUp.push(String(cell.value ?? ''))));
    expect(visibleFollowUp.join(' ')).toContain('EM EMA NEGRAO DE LIMA');
    expect(visibleFollowUp.join(' ')).toContain('Cadastro ou mandato');
  });

  it('mostra previsto, pagamento, crédito e saldo na mesma leitura da visão geral', () => {
    const workbook = buildHumanFinancialWorkbook(view, {
      generatedAt: new Date('2026-08-20T18:30:00.000Z'),
    });
    const overview = workbook.getWorksheet('Visão Geral');
    expect(overview).toBeDefined();

    const headings = overview?.getRow(4).values as unknown[];
    const creditColumn = headings.findIndex((value) => {
      if (!value || typeof value !== 'object' || !('text' in value)) return false;
      return value.text === 'Crédito compatível localizado';
    });
    expect(creditColumn).toBeGreaterThan(0);
    expect(overview?.getRow(5).getCell(creditColumn).value).toBe(4185);
    expect(String(overview?.getCell('A2').value)).toContain('Arquivo gerado em 20/08/2026 15:30');
  });

  it('preserva as ocorrências da mesma unidade em linhas auditáveis de acompanhamento', () => {
    const duplicatedView: HumanFinancialPortfolioView = {
      ...view,
      indicators: [
        ...view.indicators,
        {
          label: 'Outra informação parcial',
          count: 1,
          units: [{ sme: '0410001', name: 'EM EMA NEGRAO DE LIMA', inep: '33069247' }],
        },
      ],
    };
    const workbook = buildHumanFinancialWorkbook(duplicatedView);
    const followUp = workbook.getWorksheet('Pendências e Suspensões');
    expect(followUp).toBeDefined();

    const schoolRows = followUp?.getRows(4, followUp.rowCount - 3)?.filter((row) => (
      row.getCell(2).value === '0410001'
    ));
    expect((schoolRows?.length ?? 0)).toBeGreaterThanOrEqual(1);
    expect(schoolRows?.some((row) => String(row.getCell(1).value).includes('Cadastro'))).toBe(true);
  });

  it('diferencia visualmente pagamento informado do valor previsto', () => {
    const workbook = buildHumanFinancialWorkbook(view);
    const sheet = workbook.getWorksheet('Repasses');
    expect(sheet).toBeDefined();
    const paidCell = sheet?.getCell(4, 15);
    const plannedCell = sheet?.getCell(4, 12);
    expect(paidCell?.font?.color?.argb).toBeDefined();
    expect(paidCell?.font?.color?.argb).not.toBe(plannedCell?.font?.color?.argb);
    expect(sheet?.getRow(3).values).toContain('Programado Custeio');
    expect(sheet?.getRow(3).values).toContain('Programado Capital');
    expect(sheet?.getRow(3).values).toContain('Documento do crédito');
  });

  it('não expõe metadados ou vocabulário técnico do backend', () => {
    const workbook = buildHumanFinancialWorkbook(view);
    const visible = workbook.worksheets.flatMap((sheet) => {
      const values: string[] = [];
      sheet.eachRow((row) => row.eachCell((cell) => values.push(String(cell.value ?? ''))));
      return values;
    }).join(' ').toLowerCase();

    for (const forbidden of [
      'sha256', 'parser', 'sourceurl', 'technicalclassification', 'pagesfetched',
      'requesthash', 'payload', 'retry', 'retentativa', 'hash',
    ]) {
      expect(visible).not.toContain(forbidden);
    }
    expect(visible).toContain('2026');
    expect(visible).toContain('saldo total informado');
    expect(visible).toContain('posição');
    expect(visible).toContain('repasses informados');
    expect(visible).toContain('contas vinculadas');
    expect(visible).toContain('prestação de contas');
  });
});
