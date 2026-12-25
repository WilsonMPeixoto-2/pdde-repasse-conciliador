import PQueue from 'p-queue';

export interface RateLimitedQueueOptions {
  concurrency: number;
  intervalCap: number;
  intervalMs: number;
  timeoutMs?: number;
  strict?: boolean;
}

export interface RunRateLimitedOptions extends RateLimitedQueueOptions {
  signal?: AbortSignal;
}

export interface RateLimitedWorkerContext {
  index: number;
  signal?: AbortSignal;
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} deve ser um inteiro positivo.`);
  }
  return value;
}

export function createRateLimitedQueue(options: RateLimitedQueueOptions): PQueue {
  const concurrency = positiveInteger(options.concurrency, 'concurrency');
  const intervalCap = positiveInteger(options.intervalCap, 'intervalCap');
  const interval = positiveInteger(options.intervalMs, 'intervalMs');
  const timeout = options.timeoutMs === undefined
    ? undefined
    : positiveInteger(options.timeoutMs, 'timeoutMs');

  return new PQueue({
    concurrency,
    intervalCap,
    interval,
    ...(timeout === undefined ? {} : { timeout }),
    strict: options.strict ?? true,
  });
}

/**
 * O deadline começa quando o trabalho realmente inicia. PQueue não recebe
 * timeout próprio: sua corrida de promessas liberaria a vaga antes do término
 * do I/O, permitindo tarefas órfãs e violando a concorrência real.
 */
async function executeRateLimited<T, R>(
  items: readonly T[],
  worker: (item: T, context: RateLimitedWorkerContext) => Promise<R>,
  options: RunRateLimitedOptions,
  stopOnError: boolean,
): Promise<PromiseSettledResult<R>[]> {
  options.signal?.throwIfAborted();
  const { timeoutMs, signal: externalSignal, ...queueOptions } = options;
  const deadline = timeoutMs === undefined ? undefined : positiveInteger(timeoutMs, 'timeoutMs');
  const queue = createRateLimitedQueue(queueOptions);
  const cancellation = new AbortController();
  const forwardAbort = () => cancellation.abort(externalSignal?.reason);
  externalSignal?.addEventListener('abort', forwardAbort, { once: true });
  if (externalSignal?.aborted) forwardAbort();
  const active = new Set<Promise<R>>();
  try {
    const tasks = items.map((item, index) => {
      const promise = queue.add(() => {
        const running = (async () => {
          const task = new AbortController();
          const abort = () => task.abort(cancellation.signal.reason);
          cancellation.signal.addEventListener('abort', abort, { once: true });
          if (cancellation.signal.aborted) abort();
          const timer = deadline === undefined ? undefined : setTimeout(() => {
            task.abort(new Error(`Task timed out after ${deadline}ms (deadline cooperativo)`));
          }, deadline);
          try {
            task.signal.throwIfAborted();
            const value = await worker(item, { index, signal: task.signal });
            // Não aceitar resposta tardia de adaptador que ignorou o sinal.
            task.signal.throwIfAborted();
            return value;
          } catch (cause) {
            const reason = task.signal.aborted ? task.signal.reason : cause;
            if (stopOnError && !cancellation.signal.aborted) cancellation.abort(reason);
            throw reason;
          } finally {
            if (timer !== undefined) clearTimeout(timer);
            cancellation.signal.removeEventListener('abort', abort);
          }
        })();
        active.add(running);
        void running.then(() => active.delete(running), () => active.delete(running));
        return running;
      }, { signal: cancellation.signal }) as Promise<R>;
      return promise.catch((cause) => {
        if (stopOnError && !cancellation.signal.aborted) cancellation.abort(cause);
        throw cause;
      });
    });
    const results = await Promise.allSettled(tasks);
    // Abort global do PQueue rejeita .add() antes do cleanup do worker.
    // Aguardar o trabalho realmente em curso, sem iniciar os pendentes.
    await Promise.allSettled([...active]);
    cancellation.signal.throwIfAborted();
    return results;
  } finally {
    externalSignal?.removeEventListener('abort', forwardAbort);
  }
}

export async function runRateLimitedSettled<T, R>(
  items: readonly T[],
  worker: (item: T, context: RateLimitedWorkerContext) => Promise<R>,
  options: RunRateLimitedOptions,
): Promise<PromiseSettledResult<R>[]> {
  return executeRateLimited(items, worker, options, false);
}

export async function runRateLimited<T, R>(
  items: readonly T[],
  worker: (item: T, context: RateLimitedWorkerContext) => Promise<R>,
  options: RunRateLimitedOptions,
): Promise<R[]> {
  const results = await executeRateLimited(items, worker, options, true);
  return results.map((result) => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}
