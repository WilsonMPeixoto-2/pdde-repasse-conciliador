import {expect,it} from 'vitest';
import {readFileSync} from 'node:fs';
import ExcelJS from 'exceljs';
import {probeOfficialSource,parseOfficialSourceCatalog} from '../../scripts/probe-official-source-catalog';
const entry={id:'antonieta',sourceId:'FNDE_ANTONIETA_PRODUCTS',role:'CANDIDATE' as const,scope:'Só metadado',probe:'ARTIFACT_METADATA' as const,url:'https://www.fnde.gov.br/example',promotable:false as const};
it('separa metadado e transporte de cobertura financeira e hash do artefato',async()=>{
 const mock=async()=>new Response(JSON.stringify({name:'saldo.txt.gz',size:1234,lastUpdated:'2026-12-26T00:00:00Z'}),{status:200});
 const result=await probeOfficialSource(entry,mock as typeof fetch);
 expect(result).toMatchObject({status:'METADATA_AVAILABLE',httpStatus:200,dataCoverage:null,dataSha256:null,promotable:false,metadata:{name:'saldo.txt.gz',size:1234}});
 expect(result.responseSha256).toMatch(/^[a-f0-9]{64}$/);
});
it('não promove página de erro nem usa uma fonte restrita',async()=>{
 expect(await probeOfficialSource(entry,(async()=>new Response('erro',{status:503})) as typeof fetch)).toMatchObject({status:'INCONCLUSIVE',httpStatus:503});
 expect(await probeOfficialSource(entry,(async()=>new Response('<html>Erro</html>',{status:200})) as typeof fetch)).toMatchObject({status:'INCONCLUSIVE',httpStatus:200});
 expect(await probeOfficialSource({id:'bb',sourceId:'BB_GESTAO_AGIL',role:'RESTRICTED',scope:'UEx',probe:'NONE',promotable:false},(()=>{throw Error('não deve conectar')}) as typeof fetch)).toMatchObject({status:'NOT_PROBED_RESTRICTED',dataCoverage:null});
});
it('descobre destinações 2027 sem criar registros financeiros nem inferir ausência de direitos',async()=>{
 const catalog={...entry,probe:'DESTINATION_CATALOG' as const};
 expect(await probeOfficialSource(catalog,(async()=>new Response('\uFEFF[]')) as typeof fetch)).toMatchObject({status:'DESTINATIONS_EMPTY',destinations:[],dataCoverage:null,promotable:false});
 expect(await probeOfficialSource(catalog,(async()=>new Response('[{"id":"01","value":"PDDE exemplo"}]')) as typeof fetch)).toMatchObject({status:'DESTINATIONS_AVAILABLE',destinations:[{id:'01',value:'PDDE exemplo'}],dataCoverage:null,promotable:false});
});

const catalogRaw=JSON.parse(readFileSync('backend/source-contracts/official-sources.json','utf8'));
const catalog=parseOfficialSourceCatalog(catalogRaw);
it('liga sondas ao catálogo de autoridade e bloqueia divergência de exercício ou fonte',()=>{
 expect(catalog.sources.filter(s=>s.fiscalYear===2027)).toHaveLength(4);
 expect(catalog.sources.filter(s=>s.fiscalYear===2027).every(s=>s.dataProductId==='PDDEINFO_DISCOVERY_2027'&&!s.promotable)).toBe(true);
 const e=catalog.sources.find(s=>s.id==='pddeinfo-attendance-2027')!;
 for(const invalid of [
  {...e,sourceId:'INEXISTENTE'}, {...e,dataProductId:'PDDEINFO_REPASSES_2026'},
  {...e,url:e.url!.replace('an_exercicio=2027','an_exercicio=2026')}, {...e,fiscalYear:undefined,dataProductId:undefined},
  {...e,role:'PRIMARY'}, {...e,sourceId:'BB_GESTAO_AGIL'}
 ]) expect(()=>parseOfficialSourceCatalog({...catalogRaw,sources:[invalid]})).toThrow();
 expect(()=>parseOfficialSourceCatalog({...catalogRaw,sources:[e,e]})).toThrow(/duplicada/);
});
it('separa metadata Olinda, amostra estrutural e indisponibilidade',async()=>{
 const meta=catalog.sources.find(s=>s.id==='olinda-metadata')!;
 const data=catalog.sources.find(s=>s.id==='olinda-financial-2026')!;
 const mock=(b:string,status=200)=>(async()=>new Response(b,{status})) as typeof fetch;
 expect(await probeOfficialSource(meta,mock('<edmx:Edmx><Property Name="DT_REC_DISPONIVEL_CONTA"/><Property Name="REC_DISPONIVEL_CONTA"/></edmx:Edmx>'))).toMatchObject({status:'OLINDA_METADATA_AVAILABLE',sourceIntegrationState:'ACCESS_BLOCKED',dataCoverage:null});
 expect(await probeOfficialSource(data,mock('ORA-04063',500))).toMatchObject({status:'INCONCLUSIVE',httpStatus:500});
 expect(await probeOfficialSource(data,mock('{"value":[{"ANO_EXERCICIO":"2025","REC_DISPONIVEL_CONTA":1,"DT_REC_DISPONIVEL_CONTA":null}]}'))).toMatchObject({status:'INCONCLUSIVE'});
 const sample=await probeOfficialSource(data,mock('{"value":[{"ANO_EXERCICIO":"2026","REC_DISPONIVEL_CONTA":12345,"DT_REC_DISPONIVEL_CONTA":"2026-01-01","CNPJ":"PII-NOT-PERSISTED"}]}'));
 expect(sample).toMatchObject({status:'OLINDA_SAMPLE_AVAILABLE',olindaData:{sampleRows:1},dataCoverage:null,dataSha256:null,promotable:false});
 expect(JSON.stringify(sample)).not.toContain('PII-NOT-PERSISTED');
});
it('valida estrutura real de 2027 sem promover cobertura ou aceitar planilha de 2026',async()=>{
 const e=catalog.sources.find(s=>s.id==='pddeinfo-attendance-2027')!;
 const w=new ExcelJS.Workbook();const s=w.addWorksheet('Atendimento');
 for(const [row,value] of [[4,'Ano: 2027'],[5,'UF: RJ'],[6,'Rede de Ensino: ADMINISTRAÇÃO PÚBLICA MUNICIPAL'],[7,'Município: RIO DE JANEIRO (RJ)'],[8,'Situação: Pagos'],[9,'Tipo de Relatório: Detalhado por Escola']] as const) s.getRow(row).getCell(4).value=value;
 s.getRow(11).values=['Ano','Código Escola','CNPJ Executora','Programa','Destinação','Data de Liberação'];
 const probe=async()=>{const b=await w.xlsx.writeBuffer();return probeOfficialSource(e,(async()=>new Response(new Uint8Array(b))) as typeof fetch);};
 expect(await probe()).toMatchObject({status:'ATTENDANCE_STRUCTURE_EMPTY',attendance:{fiscalYear:2027,dataRows:0},dataCoverage:null,dataSha256:null,promotable:false});
 s.getRow(12).values=[2027,'00000001','PII-NOT-PERSISTED','02','01','2027-01-01'];
 const result=await probe();expect(result).toMatchObject({status:'ATTENDANCE_STRUCTURE_AVAILABLE',attendance:{dataRows:1},dataCoverage:null,promotable:false});
 expect(JSON.stringify(result)).not.toContain('PII-NOT-PERSISTED');
 s.getRow(12).getCell(1).value=2026;expect(await probe()).toMatchObject({status:'INCONCLUSIVE'});
 s.getRow(12).getCell(1).value=2027;
 s.getRow(4).getCell(4).value='Ano: 2026';expect(await probe()).toMatchObject({status:'INCONCLUSIVE'});
});
