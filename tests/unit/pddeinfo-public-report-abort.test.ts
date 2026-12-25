import { expect, test, vi } from 'vitest';
const { collect }=vi.hoisted(()=>({collect:vi.fn()}));
vi.mock('../../backend/adapters/browser-assisted-source',()=>({collectWithAssistedBrowser:collect}));
import { fetchPddeInfoPublicReport } from '../../backend/adapters/pddeinfo-public-reports';
test('fallback do relatório recebe o mesmo sinal de cancelamento do worker',async()=>{
  const controller=new AbortController();const reason=new Error('deadline cooperativo');
  collect.mockImplementation(async ({signal})=>{expect(signal).toBe(controller.signal);controller.abort(reason);signal.throwIfAborted();});
  await expect(fetchPddeInfoPublicReport({
    filter:{kind:'BALANCE',month:'06-2026',cnpj:'04500463000173'},
    browserFallback:true,signal:controller.signal,fetchImpl:vi.fn(async()=>new Response('',{status:503})),
  })).rejects.toBe(reason);
  expect(collect).toHaveBeenCalledTimes(1);
});