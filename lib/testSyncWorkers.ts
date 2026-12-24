import type { SyncOperationResult, SyncPayload } from "./syncOperation";
import { formatSyncWorkerResultLine } from "./workers/syncProtocol";

type SpawnedWorker = {
  payload: SyncPayload & { clientId?: string };
  exit: (code?: number, result?: SyncOperationResult) => void;
  exited: boolean;
};

// `spawnSyncWorker` only reads pid, the piped streams, `exited` and `kill`
// off the child. A full `Subprocess` cannot be faked, so the global slot is
// viewed as holding either the real spawn or this stand-in.
type FakeSubprocess = {
  pid: number;
  stdout: ReadableStream<Uint8Array>;
  stderr: null;
  exited: Promise<number>;
  kill: () => void;
};
type FakeSpawn = (cmd: Parameters<typeof Bun.spawn>[0]) => FakeSubprocess;
type BunGlobal = { Bun: { spawn: typeof Bun.spawn | FakeSpawn } };

const bunGlobal: BunGlobal = globalThis;

const flush = async () => {
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

/**
 * Runs the sync job queue without launching real sync workers: the queue reads
 * `globalThis.Bun.spawn` at call time, so swapping it out is enough.
 */
export function installFakeSyncWorkers() {
  const originalSpawn = bunGlobal.Bun.spawn;
  const spawned: SpawnedWorker[] = [];
  let nextWorkerToFinish = 0;

  const fakeSpawn: FakeSpawn = (cmd) => {
    let resolveExit: (code: number) => void = () => {};
    const exited = new Promise<number>((resolve) => {
      resolveExit = resolve;
    });
    const output = new TransformStream<Uint8Array, Uint8Array>();
    const writer = output.writable.getWriter();
    const worker: SpawnedWorker = {
      payload: JSON.parse(cmd[3]),
      exit: (code = 0, result) => {
        if (worker.exited) return;
        worker.exited = true;
        if (result) {
          void writer.write(new TextEncoder().encode(`${formatSyncWorkerResultLine(result)}\n`));
        }
        void writer.close();
        resolveExit(code);
      },
      exited: false
    };
    spawned.push(worker);
    return {
      // The liveness probe in startSyncJob signals pid 0 at this process, which
      // always succeeds — a synthetic pid would read as a dead worker.
      pid: process.pid,
      stdout: output.readable,
      stderr: null,
      exited,
      kill: () => {}
    };
  };
  bunGlobal.Bun.spawn = fakeSpawn;

  return {
    spawned,
    /** Exit the oldest still-running worker and let the monitor promote the queue. */
    finishNext: async (result?: SyncOperationResult) => {
      const worker = spawned[nextWorkerToFinish];
      if (!worker) throw new Error("No spawned worker left to finish.");
      nextWorkerToFinish += 1;
      worker.exit(0, result);
      await flush();
    },
    // Leaving a worker unfinished would strand its 10-minute timeout timer, and
    // exiting one promotes the next — so drain until the queue stops producing.
    drainAndRestore: async () => {
      while (spawned.some((worker) => !worker.exited)) {
        spawned.forEach((worker) => worker.exit(0));
        await flush();
      }
      bunGlobal.Bun.spawn = originalSpawn;
    }
  };
}
