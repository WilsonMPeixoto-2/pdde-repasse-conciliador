import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';
import ExcelJS from 'exceljs';
import {unzipSync} from 'fflate';
import {SOURCE_CATALOG, DATA_PRODUCT_CATALOG} from '../backend/core/source-catalog';

const entrySchema=z.object({
  id:z.string().min(1), sourceId:z.string().min(1).nullable(), fiscalYear:z.literal([2026,2027]).optional(), dataProductId:z.string().min(1).optional(), role:z.enum(['PRIMARY','AGGREGATE_CONTROL','CANDIDATE','LEGAL_CONTEXT','RESTRICTED']),
  scope:z.string().min(1), url:z.url().optional(),
  probe:z.enum(['PAGE','ARTIFACT_METADATA','DESTINATION_CATALOG','OLINDA_METADATA','OLINDA_DATA','ATTENDANCE_STRUCTURE','NONE']), promotable:z.literal(false)
}).strict().refine(s=>s.probe==='NONE'?s.url===undefined:!!s.url&&s.url.startsWith('https://'));
const metadataSchema=z.object({name:z.string().min(1),size:z.number().int().positive().nullable(),lastUpdated:z.iso.datetime({offset:true}).nullable()});
type Entry=z.infer<typeof entrySchema>;
const sourcesById=new Map(SOURCE_CATALOG.map(s=>[s.id as string,s]));
const productsById=new Map(DATA_PRODUCT_CATALOG.map(p=>[p.id as string,p]));
export function parseOfficialSourceCatalog(input:unknown) {
  const catalog=z.object({schemaVersion:z.literal(1),verifiedAt:z.iso.date(),sources:z.array(entrySchema).min(1)}).strict().parse(input);
  const ids=new Set<string>();
  for(const entry of catalog.sources){
    if(ids.has(entry.id)) throw new Error('Sonda duplicada: '+entry.id);
    ids.add(entry.id);
    const source=entry.sourceId===null?undefined:sourcesById.get(entry.sourceId);
    if(entry.role==='LEGAL_CONTEXT'?entry.sourceId!==null:!source) throw new Error('Fonte canônica incompatível: '+entry.id);
    if(source?.integrationState==='CREDENTIAL_REQUIRED' && (entry.probe!=='NONE'||entry.role!=='RESTRICTED')) throw new Error('Fonte restrita não pode ser sondada: '+entry.id);
    if(entry.role==='PRIMARY'&&source?.integrationState!=='ACTIVE') throw new Error('Fonte sem integração ativa: '+entry.id);
    if(['ATTENDANCE_STRUCTURE','DESTINATION_CATALOG','OLINDA_DATA'].includes(entry.probe)&&entry.fiscalYear===undefined) throw new Error('Sonda por exercício sem exercício explícito: '+entry.id);
    if(entry.fiscalYear!==undefined){
      const product=productsById.get(entry.dataProductId??'');
      if(!product||product.sourceId!==entry.sourceId||product.fiscalYear!==entry.fiscalYear) throw new Error('Produto/exercício incompatível: '+entry.id);
      if(entry.fiscalYear===2027 && (product.state!=='PILOT_REQUIRED'||entry.role!=='CANDIDATE')) throw new Error('2027 permanece descoberta segregada: '+entry.id);
      if(entry.url){
        const url=new URL(entry.url);
        if(entry.probe==='ATTENDANCE_STRUCTURE'&&url.searchParams.get('an_exercicio')!==String(entry.fiscalYear)) throw new Error('Exercício divergente na URL: '+entry.id);
        if(entry.probe==='DESTINATION_CATALOG'&&!url.pathname.includes('/ano/'+entry.fiscalYear+'/')) throw new Error('Exercício divergente na URL: '+entry.id);
        if(entry.probe==='OLINDA_DATA'&&!url.searchParams.get('$filter')?.includes("ANO_EXERCICIO eq '"+entry.fiscalYear+"'")) throw new Error('Exercício divergente na URL: '+entry.id);
      }
    } else if(entry.dataProductId!==undefined) throw new Error('Produto sem exercício explícito: '+entry.id);
  }
  return catalog;
}
const olindaFields=['DT_REC_DISPONIVEL_CONTA','REC_DISPONIVEL_CONTA'];
function validateOlindaMetadata(body:Buffer){
  const xml=body.toString('utf8');
  if(!/<(?:\w+:)?Edmx\b/i.test(xml)||!olindaFields.every(name=>new RegExp('Name=["\']'+name+'["\']').test(xml))) throw new Error('Metadado Olinda incompatível');
  return {fields:olindaFields};
}
function validateOlindaData(body:Buffer,year:number|undefined){
  const rows=z.object({value:z.array(z.record(z.string(),z.unknown())).max(1)}).parse(JSON.parse(body.toString('utf8').replace(/^\uFEFF/,''))).value;
  for(const row of rows) if(String(row.ANO_EXERCICIO)!==String(year)||!olindaFields.every(name=>Object.hasOwn(row,name))) throw new Error('Amostra Olinda incompatível com exercício/campos');
  return {sampleRows:rows.length};
}
async function inspectAttendanceStructure(body:Buffer,year:number|undefined){
  // Limite de expansão antes do parser: metadados da ZIP nunca viram fato financeiro.
  let expanded=0, files=0;
  unzipSync(body,{filter:file=>{
    expanded+=file.originalSize;files++;
    if(expanded>25_000_000||files>1000) throw new Error('XLSX excede limites de expansão');
    return false;
  }});
  const workbook=new ExcelJS.Workbook();
  await workbook.xlsx.load(body as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  const sheet=workbook.getWorksheet('Atendimento');
  if(!sheet||sheet.rowCount>10000||sheet.columnCount>100) throw new Error('Estrutura Atendimento incompatível');
  const text=(r:number)=>{const values=new Set<string>();sheet.getRow(r).eachCell(cell=>{const value=cell.text.trim();if(value)values.add(value);});return values.size===1?[...values][0]:null;};
  if(text(4)!=='Ano: '+year||text(5)!=='UF: RJ'||text(6)!=='Rede de Ensino: ADMINISTRAÇÃO PÚBLICA MUNICIPAL'||text(7)!=='Município: RIO DE JANEIRO (RJ)'||text(8)!=='Situação: Pagos'||text(9)!=='Tipo de Relatório: Detalhado por Escola') throw new Error('Exercício/escopo do Atendimento não comprovados');
  const headers:string[]=[];
  let yearColumn=0;
  sheet.getRow(11).eachCell((cell,col)=>{const label=cell.text.trim();headers.push(label);if(label==='Ano')yearColumn=col;});
  if(!['Ano','Código Escola','CNPJ Executora','Programa','Destinação','Data de Liberação'].every(h=>headers.includes(h))) throw new Error('Colunas Atendimento incompatíveis');
  let rows=0;
  sheet.eachRow((row,n)=>{if(n>11&&row.hasValues){if(row.getCell(yearColumn).text.trim()!==String(year))throw new Error('Linha do Atendimento fora do exercício');rows++;}});
  return {fiscalYear:year,worksheet:'Atendimento',dataRows:rows};
}

export async function probeOfficialSource(entry: Entry, fetchImpl:typeof fetch=fetch) {
  const start=Date.now();
  const common={id:entry.id,sourceId:entry.sourceId,sourceIntegrationState:entry.sourceId===null?null:sourcesById.get(entry.sourceId)?.integrationState??null,fiscalYear:entry.fiscalYear??null,dataProductId:entry.dataProductId??null,dataProductState:entry.dataProductId?productsById.get(entry.dataProductId)?.state??null:null,role:entry.role,scope:entry.scope,checkedAt:new Date(start).toISOString(),dataCoverage:null,dataSha256:null,promotable:false as const};
  if(entry.probe==='NONE') return {...common,status:'NOT_PROBED_RESTRICTED',httpStatus:null,latencyMs:null,responseSha256:null,responseBytes:null};
  let statusCode:number|null=null;
  try {
    const response=await fetchImpl(entry.url!,{headers:{Accept:['PAGE','ATTENDANCE_STRUCTURE','OLINDA_METADATA'].includes(entry.probe)?'*/*':'application/json','User-Agent':'4CRE-PDDE-Source-Catalog/1.0'},signal:AbortSignal.timeout(20000)});
    statusCode=response.status;
    if(!response.ok) throw new Error('HTTP '+response.status);
    const length=Number(response.headers.get('content-length')??0);
    if(length>2_000_000) throw new Error('Resposta maior que limite de sondagem');
    const chunks:Uint8Array[]=[];let count=0;
    const reader=response.body?.getReader();
    if(!reader) throw new Error('Resposta sem corpo');
    try {
      while(true){const item=await reader.read();if(item.done)break;count+=item.value.byteLength;
        if(count>2_000_000){await reader.cancel();throw new Error('Resposta maior que limite de sondagem');}chunks.push(item.value);}
    } finally {reader.releaseLock();}
    const body=Buffer.concat(chunks);
    if(!body.length) throw new Error('Resposta vazia');
    const responseSha256=createHash('sha256').update(body).digest('hex');
    const metadata=entry.probe==='ARTIFACT_METADATA'?metadataSchema.parse(JSON.parse(body.toString('utf8').replace(/^\uFEFF/,''))):null;
    const destinations=entry.probe==='DESTINATION_CATALOG'?z.array(z.object({id:z.string().min(1),value:z.string().min(1)}).strict()).parse(JSON.parse(body.toString('utf8').replace(/^\uFEFF/,''))):null;
    if(destinations && new Set(destinations.map(d=>d.id)).size!==destinations.length) throw new Error('Identificadores de destinação duplicados');
    const olindaMetadata=entry.probe==='OLINDA_METADATA'?validateOlindaMetadata(body):null;
    const olindaData=entry.probe==='OLINDA_DATA'?validateOlindaData(body,entry.fiscalYear):null;
    const attendance=entry.probe==='ATTENDANCE_STRUCTURE'?await inspectAttendanceStructure(body,entry.fiscalYear):null;
    return {...common,status:olindaMetadata?'OLINDA_METADATA_AVAILABLE':olindaData?(olindaData.sampleRows?'OLINDA_SAMPLE_AVAILABLE':'OLINDA_SAMPLE_EMPTY'):attendance?(attendance.dataRows?'ATTENDANCE_STRUCTURE_AVAILABLE':'ATTENDANCE_STRUCTURE_EMPTY'):metadata?'METADATA_AVAILABLE':destinations?(destinations.length?'DESTINATIONS_AVAILABLE':'DESTINATIONS_EMPTY'):'PAGE_REACHABLE',httpStatus:statusCode,latencyMs:Date.now()-start,responseSha256,responseBytes:count,metadata,destinations,olindaMetadata,olindaData,attendance};
  } catch(error) {
    return {...common,status:'INCONCLUSIVE',httpStatus:statusCode,latencyMs:Date.now()-start,responseSha256:null,responseBytes:null,error:error instanceof Error?error.message:'Falha de sondagem'};
  }
}

async function main(){
  const catalog=parseOfficialSourceCatalog(JSON.parse(await readFile(resolve('backend/source-contracts/official-sources.json'),'utf8')));
  const observations=[];
  // Small serial read-only requests, never retrieve large datasets, bank credentials or personal records here.
  for(const entry of catalog.sources) observations.push(await probeOfficialSource(entry));
  const dest=resolve(process.argv[2]??'artifacts/official-source-catalog.json');
  await mkdir(dirname(dest),{recursive:true});
  await writeFile(dest,JSON.stringify({schemaVersion:1,generatedAt:new Date().toISOString(),observations},null,2)+'\n');
  console.log(JSON.stringify(observations.map(({id,status,httpStatus})=>({id,status,httpStatus})),null,2));
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url)
  main().catch(error=>{console.error(error);process.exitCode=1});
