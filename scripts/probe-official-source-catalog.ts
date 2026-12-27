import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {dirname,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';

const entrySchema=z.object({
  id:z.string().min(1), role:z.enum(['PRIMARY','AGGREGATE_CONTROL','CANDIDATE','LEGAL_CONTEXT','RESTRICTED']),
  scope:z.string().min(1), url:z.url().optional(),
  probe:z.enum(['PAGE','ARTIFACT_METADATA','DESTINATION_CATALOG','NONE']), promotable:z.literal(false)
}).strict().refine(s=>s.probe==='NONE'?s.url===undefined:!!s.url&&s.url.startsWith('https://'));
const metadataSchema=z.object({name:z.string().min(1),size:z.number().int().positive().nullable(),lastUpdated:z.iso.datetime({offset:true}).nullable()});
type Entry=z.infer<typeof entrySchema>;

export async function probeOfficialSource(entry: Entry, fetchImpl:typeof fetch=fetch) {
  const start=Date.now();
  const common={id:entry.id,role:entry.role,scope:entry.scope,checkedAt:new Date(start).toISOString(),dataCoverage:null,dataSha256:null,promotable:false as const};
  if(entry.probe==='NONE') return {...common,status:'NOT_PROBED_RESTRICTED',httpStatus:null,latencyMs:null,responseSha256:null,responseBytes:null};
  let statusCode:number|null=null;
  try {
    const response=await fetchImpl(entry.url!,{headers:{Accept:entry.probe==='PAGE'?'*/*':'application/json','User-Agent':'4CRE-PDDE-Source-Catalog/1.0'},signal:AbortSignal.timeout(20000)});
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
    return {...common,status:metadata?'METADATA_AVAILABLE':destinations?(destinations.length?'DESTINATIONS_AVAILABLE':'DESTINATIONS_EMPTY'):'PAGE_REACHABLE',httpStatus:statusCode,latencyMs:Date.now()-start,responseSha256,responseBytes:count,metadata,destinations};
  } catch(error) {
    return {...common,status:'INCONCLUSIVE',httpStatus:statusCode,latencyMs:Date.now()-start,responseSha256:null,responseBytes:null,error:error instanceof Error?error.message:'Falha de sondagem'};
  }
}

async function main(){
  const catalog=z.object({schemaVersion:z.literal(1),verifiedAt:z.iso.date(),sources:z.array(entrySchema).min(1)}).strict().parse(JSON.parse(await readFile(resolve('backend/source-contracts/official-sources.json'),'utf8')));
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
