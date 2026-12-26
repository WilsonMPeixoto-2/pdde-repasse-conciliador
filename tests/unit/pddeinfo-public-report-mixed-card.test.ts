import { Buffer } from 'node:buffer';
import { describe, expect, it } from 'vitest';
import { fetchPddeInfoPublicReport, parsePddeInfoPublicReport } from '../../backend/adapters/pddeinfo-public-reports';
import { normalizeAccountingRow, normalizeBalanceRow, normalizeRegistrationRow } from '../../backend/adapters/pddeinfo-public-report-normalizer';

const item = (label: string, value: string) => `<div class="govbr-report-card-item"><span class="label">${label}</span><span class="value">${value}</span></div>`;
const fields = (values: Record<string, string>) => Object.entries(values).map(([k,v]) => item(k,v)).join('');
const card = (body: string, subtitle = '', year = '2026') => `<div class="govbr-report-card"><div class="govbr-report-card-header"><h2>ESCOLA TESTE</h2><span class="year">${year}</span></div>${subtitle}<div class="govbr-report-card-body">${body}</div></div>`;
const balance = (number: string, program: string, funds: string) => `<div class="consulta-saldo-conta">${fields({Banco:'001','Agência':'0249',Conta:number,'Mês/Ano':'11','Saldo Conta':'R$ 0,00','Saldo Fundos':funds,'Saldo Poupança':'R$ 0,00','Saldo RDB/CDB':'R$ 0,00',Programa:program})}</div>`;
const subtitle = '<div class="govbr-card-subtitle"><span><strong>CNPJ:</strong> 12345678000190</span></div>';
const mixed = (html: string) => Buffer.concat([Buffer.from('\ufeff','utf8'),Buffer.from('<html><body>Informação:','latin1'),Buffer.from(html,'utf8'),Buffer.from('Página</body></html>','latin1')]);
const query = async (kind: 'BALANCE' | 'ACCOUNTING' | 'REGISTRATION', bytes: Buffer) => fetchPddeInfoPublicReport({filter: kind === 'BALANCE' ? {kind,month:'11-2026',cnpj:'12345678000190'} : {kind,fiscalYear:2026,inep:'33069247'},browserFallback:false,fetchImpl:async()=>new Response(new Uint8Array(bytes),{headers:{'content-type':'text/html; charset=iso-8859-1'}})});

describe('GOV.BR report cards of December 2026', () => {
  it('recovers two account rows, source CNPJ and component balances from mixed encoding', async () => {
    const bytes = mixed(card(balance('0000546119','PDDE QUALIDADE','R$ 2.995,04')+balance('0000549533','PDDE','R$ 0,00'),subtitle,'11'));
    const result = await query('BALANCE',bytes);
    expect(result.rawBytes).toEqual(bytes);
    expect(result.rows.map(row=>normalizeBalanceRow(row,'2026-11-30'))).toEqual([
      expect.objectContaining({uexCnpj:'12345678000190',account:'0000546119',programName:'PDDE QUALIDADE',fundBalanceCents:299504,totalReportedBalanceCents:299504}),
      expect.objectContaining({uexCnpj:'12345678000190',account:'0000549533',programName:'PDDE',fundBalanceCents:0,totalReportedBalanceCents:0}),
    ]);
  });
  it('does not supply an absent or ambiguous CNPJ from the request', () => {
    expect(()=>parsePddeInfoPublicReport(card(balance('1','PDDE','R$ 0,00')),'BALANCE')).toThrow(/CNPJ/);
    expect(()=>parsePddeInfoPublicReport(card(balance('1','PDDE','R$ 0,00'),subtitle+subtitle),'BALANCE')).toThrow(/CNPJ/);
  });
  it('rejects repeated conflicting fields instead of losing a value', () => {
    expect(()=>parsePddeInfoPublicReport(card(item('Código','33069247')+item('Código','33069248')),'REGISTRATION')).toThrow(/Conflicting/);
  });
  it('recovers accounting accents without altering suspension or monetary facts', async () => {
    const result=await query('ACCOUNTING',mixed(card(fields({'Código':'33069247',Programa:'PDDE','CNPJ Executora UEx':'12345678000190','Situação PC UEx':'Adimplente','Suspensão UEx':'NAO','Valor Total Previsto':'R$ 8.370,00'}))));
    expect(normalizeAccountingRow(result.rows[0]!)).toMatchObject({schoolInep:'33069247',uexCnpj:'12345678000190',accountingStatus:'Adimplente',paymentSuspended:false,expectedTotalCents:837000});
  });
  it('retains a genuinely Latin-1 card and decodes a separate UTF-8 card', async () => {
    const registration = (school: string, network: string) => card(fields({'Código':school,'CNPJ UEX':'12345678000190','Rede de Ensino':network,'Data Fim do Mandato':'31/12/2029'}));
    const bytes=Buffer.concat([Buffer.from('<html><body>','latin1'),Buffer.from(registration('33069247','ADMINISTRAÇÃO PÚBLICA MUNICIPAL'),'latin1'),Buffer.from(registration('33069248','ADMINISTRAÇÃO PÚBLICA MUNICIPAL'),'utf8'),Buffer.from('</body></html>','latin1')]);
    const result=await query('REGISTRATION',bytes);
    expect(result.rows.map(normalizeRegistrationRow)).toEqual(['33069247','33069248'].map(schoolInep=>expect.objectContaining({schoolInep,network:'ADMINISTRAÇÃO PÚBLICA MUNICIPAL',mandateEndDate:'2029-12-31'})));
  });
});
