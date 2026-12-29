/*
 * Start of the worker threads of the extension (src/worker.ts).
 *
 * A worker thread that never starts gives no error: its messages just stay
 * unanswered, and everything waiting for them waits forever.
 */
import { Worker, WorkerOptions } from "worker_threads";

const ONLINE_CHECK_INTERVAL_MS = 500;
const ONLINE_MAX_CHECKS = 10;

/**
 * Creates a worker thread that does not inherit the node flags of the extension
 * host. With F5, the extension host runs with --inspect-brk: a worker inheriting
 * it stops before its first line, waiting for a debugger that never attaches.
 */
export function createWorker(
  scriptPath: string,
  options: WorkerOptions = {},
): Worker {
  return new Worker(scriptPath, { ...options, execArgv: [] });
}

/**
 * Resolves to true once the worker runs, false when it stopped or did not start
 * in time. To call right after the worker is created.
 *
 * Counts checks instead of comparing clocks: when the extension host freezes
 * for several seconds at startup, the "online" event is late too, and a single
 * timer would fire before it and give up on a healthy worker.
 */
export function waitForWorkerOnline(
  worker: Pick<Worker, "once" | "off">,
  checkIntervalMs = ONLINE_CHECK_INTERVAL_MS,
): Promise<boolean> {
  return new Promise((resolve) => {
    let checks = 0;
    const finish = (isOnline: boolean) => {
      clearInterval(timer);
      worker.off("online", onOnline);
      worker.off("error", onStopped);
      worker.off("exit", onStopped);
      resolve(isOnline);
    };
    const onOnline = () => finish(true);
    const onStopped = () => finish(false);
    const timer = setInterval(() => {
      checks++;
      if (checks >= ONLINE_MAX_CHECKS) {
        finish(false);
      }
    }, checkIntervalMs);
    worker.once("online", onOnline);
    worker.once("error", onStopped);
    worker.once("exit", onStopped);
  });
}
