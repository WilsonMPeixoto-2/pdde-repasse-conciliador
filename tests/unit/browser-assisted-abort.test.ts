import { beforeEach, describe, expect, test, vi } from 'vitest';
const { launch } = vi.hoisted(()=>({launch:vi.fn()}));
vi.mock('playwright',()=>({chromium:{launch}}));
import { collectWithAssistedBrowser } from '../../backend/adapters/browser-assisted-source';

describe('cancelamento do navegador assistido',()=>{
  beforeEach(()=>launch.mockReset());
  test('não abre navegador quando sinal já abortado',async()=>{
    const controller=new AbortController();const reason=new Error('cancelado');
    controller.abort(reason);
    await expect(collectWithAssistedBrowser({url:'https://example.test/',signal:controller.signal})).rejects.toBe(reason);
    expect(launch).not.toHaveBeenCalled();
  });
  test('aborto durante launch fecha o navegador antes de navegar',async()=>{
    const controller=new AbortController();const reason=new Error('cancelado durante launch');
    const close=vi.fn(async()=>{});const newContext=vi.fn();
    launch.mockImplementation(async()=>{controller.abort(reason);return {close,newContext};});
    await expect(collectWithAssistedBrowser({url:'https://example.test/',signal:controller.signal})).rejects.toBe(reason);
    expect(close).toHaveBeenCalledTimes(1);expect(newContext).not.toHaveBeenCalled();
  });
  test('aborto durante navegação espera close real, sem retornar HTML atrasado',async()=>{
    const controller=new AbortController();const reason=new Error('deadline');
    let rejectNavigation!: (reason:Error)=>void;
    let cleanup=false;
    const goto=vi.fn(async()=>new Promise((_resolve,reject)=>{rejectNavigation=reject;setTimeout(()=>controller.abort(reason),5);}));
    const close=vi.fn(async()=>{rejectNavigation(new Error('browser closed'));await new Promise(r=>setTimeout(r,15));cleanup=true;});
    launch.mockResolvedValue({close,newContext:async()=>({newPage:async()=>({goto})})});
    await expect(collectWithAssistedBrowser({url:'https://example.test/',signal:controller.signal})).rejects.toBe(reason);
    expect(goto).toHaveBeenCalledTimes(1);expect(close).toHaveBeenCalledTimes(1);expect(cleanup).toBe(true);
  });
});