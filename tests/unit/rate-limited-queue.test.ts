import { describe, expect, test } from 'vitest';

const subjectUrl = new URL('../../backend/runtime/rate-limited-queue.ts', import.meta.url).href;

async function loadSubject(): Promise<Record<string, unknown> | null> {
  try {
    return await import(/* @vite-ignore */ subjectUrl) as Record<string, unknown>;
  } catch {
    return null;
  }
}

describe('fila HTTP limitada', () => {
  test('limita concorrência e preserva a ordem lógica dos resultados', async () => {
    const subject = await loadSubject();
    expect(subject, 'o wrapper p-queue ainda não foi implementado').not.toBeNull();
    if (!subject) return;
    const runRateLimited = subject.runRateLimited as (
      items: number[],
      worker: (item: number) => Promise<number>,
      options: Record<string, unknown>,
    ) => Promise<number[]>;

    let active = 0;
    let maxActive = 0;
    const results = await runRateLimited(
      [1, 2, 3, 4, 5],
      async (value) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 8));
        active -= 1;
        return value * 10;
      },
      { concurrency: 2, intervalCap: 20, intervalMs: 1_000 },
    );

    expect(results).toEqual([10, 20, 30, 40, 50]);
    expect(maxActive).toBeLessThanOrEqual(2);
  });

  test('respeita cancelamento externo antes de iniciar trabalho', async () => {
    const subject = await loadSubject();
    expect(subject, 'o wrapper p-queue ainda não foi implementado').not.toBeNull();
    if (!subject) return;
    const runRateLimited = subject.runRateLimited as (
      items: number[],
      worker: (item: number) => Promise<number>,
      options: Record<string, unknown>,
    ) => Promise<number[]>;

    const cancellation = new AbortController();
    const reason = new Error('coleta cancelada');
    cancellation.abort(reason);

    await expect(runRateLimited(
      [1],
      async (value) => value,
      { concurrency: 1, intervalCap: 1, intervalMs: 1_000, signal: cancellation.signal },
    )).rejects.toBe(reason);
  });
});

describe('deadline cooperativo, sem tarefas órfãs', () => {
  test('timeout não libera vaga antes de terminar limpeza e não perde resultados vizinhos', async () => {
    const { runRateLimitedSettled } = await import('../../backend/runtime/rate-limited-queue');
    let active = 0, peak = 0, completed = 0;
    const results = await runRateLimitedSettled([0,1,2,3], async (value,{signal}) => {
      active++; peak=Math.max(peak,active);
      try {
        if(value===0) {
          await new Promise<void>(resolve=>signal!.addEventListener('abort',()=>resolve(),{once:true}));
          await new Promise(resolve=>setTimeout(resolve,20)); // cleanup tardio
          signal!.throwIfAborted();
        }
        return value;
      } finally { active--;completed++; }
    },{concurrency:1,intervalCap:10,intervalMs:100,timeoutMs:10});
    expect(results.map(r=>r.status)).toEqual(['rejected','fulfilled','fulfilled','fulfilled']);
    expect(results[0]).toMatchObject({status:'rejected',reason:expect.objectContaining({message:expect.stringContaining('10ms')})});
    expect(peak).toBe(1);expect(active).toBe(0);expect(completed).toBe(4);
  });
  test('worker não cooperativo não excede concorrência nem entrega resultado atrasado',async()=>{
    const {runRateLimitedSettled}=await import('../../backend/runtime/rate-limited-queue');
    let active=0,peak=0;
    const results=await runRateLimitedSettled([0,1,2],async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,20));active--;return 1;},{concurrency:1,intervalCap:5,intervalMs:100,timeoutMs:5});
    expect(results.every(r=>r.status==='rejected')).toBe(true);
    expect(peak).toBe(1);expect(active).toBe(0);
  });
  test('cancelamento externo impede novas tarefas e aguarda cleanup antes de rejeitar',async()=>{
    const {runRateLimited}=await import('../../backend/runtime/rate-limited-queue');
    const controller=new AbortController();const reason=new Error('lease perdida');
    let started=0,active=0;
    const result=runRateLimited([1,2,3,4],async(_,{signal})=>{
      started++;active++;
      const cancellation=new Promise<void>(resolve=>signal!.addEventListener('abort',()=>resolve(),{once:true}));
      setTimeout(()=>controller.abort(reason),3);
      await cancellation;await new Promise(resolve=>setTimeout(resolve,15));active--;
      signal!.throwIfAborted();
      return 1;
    },{concurrency:1,intervalCap:10,intervalMs:100,signal:controller.signal});
    await expect(result).rejects.toBe(reason);
    expect(started).toBe(1);expect(active).toBe(0);
    await new Promise(resolve=>setTimeout(resolve,20));expect(started).toBe(1);
  });
  test('erro inesperado em modo fail-fast cancela fila e aguarda tarefas em execução',async()=>{
    const {runRateLimited}=await import('../../backend/runtime/rate-limited-queue');
    const reason=new Error('fatal');let active=0,started=0;
    await expect(runRateLimited([0,1,2,3],async(value,{signal})=>{
      active++;started++;
      try {
        if(value===0){await new Promise(r=>setTimeout(r,5));throw reason;}
        await new Promise<void>(resolve=>signal!.addEventListener('abort',()=>resolve(),{once:true}));
        await new Promise(r=>setTimeout(r,5));signal!.throwIfAborted();
        return value;
      }finally{active--;}
    },{concurrency:2,intervalCap:10,intervalMs:100})).rejects.toBe(reason);
    expect(started).toBe(2);expect(active).toBe(0);
  });
});