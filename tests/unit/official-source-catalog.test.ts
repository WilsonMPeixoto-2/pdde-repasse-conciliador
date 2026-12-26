import {expect,it} from 'vitest';
import {probeOfficialSource} from '../../scripts/probe-official-source-catalog';
const entry={id:'antonieta',role:'CANDIDATE' as const,scope:'Só metadado',probe:'ARTIFACT_METADATA' as const,url:'https://www.fnde.gov.br/example',promotable:false as const};
it('separa metadado e transporte de cobertura financeira e hash do artefato',async()=>{
 const mock=async()=>new Response(JSON.stringify({name:'saldo.txt.gz',size:1234,lastUpdated:'2026-12-26T00:00:00Z'}),{status:200});
 const result=await probeOfficialSource(entry,mock as typeof fetch);
 expect(result).toMatchObject({status:'METADATA_AVAILABLE',httpStatus:200,dataCoverage:null,dataSha256:null,promotable:false,metadata:{name:'saldo.txt.gz',size:1234}});
 expect(result.responseSha256).toMatch(/^[a-f0-9]{64}$/);
});
it('não promove página de erro nem usa uma fonte restrita',async()=>{
 expect(await probeOfficialSource(entry,(async()=>new Response('erro',{status:503})) as typeof fetch)).toMatchObject({status:'INCONCLUSIVE',httpStatus:503});
 expect(await probeOfficialSource(entry,(async()=>new Response('<html>Erro</html>',{status:200})) as typeof fetch)).toMatchObject({status:'INCONCLUSIVE',httpStatus:200});
 expect(await probeOfficialSource({id:'bb',role:'RESTRICTED',scope:'UEx',probe:'NONE',promotable:false},(()=>{throw Error('não deve conectar')}) as typeof fetch)).toMatchObject({status:'NOT_PROBED_RESTRICTED',dataCoverage:null});
});
it('descobre destinações 2027 sem criar registros financeiros nem inferir ausência de direitos',async()=>{
 const catalog={...entry,probe:'DESTINATION_CATALOG' as const};
 expect(await probeOfficialSource(catalog,(async()=>new Response('\uFEFF[]')) as typeof fetch)).toMatchObject({status:'DESTINATIONS_EMPTY',destinations:[],dataCoverage:null,promotable:false});
 expect(await probeOfficialSource(catalog,(async()=>new Response('[{"id":"01","value":"PDDE exemplo"}]')) as typeof fetch)).toMatchObject({status:'DESTINATIONS_AVAILABLE',destinations:[{id:'01',value:'PDDE exemplo'}],dataCoverage:null,promotable:false});
});
