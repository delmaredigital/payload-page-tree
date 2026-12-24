import { commitTransaction, initTransaction, killTransaction } from 'payload'
import type { PayloadRequest } from 'payload'

/** How often to try for something that someone else is changing, and how long to pause in between. About a second in all. */
const TRIES = 20
const PAUSE = 50
/** How long a move waits for those before it. One that takes longer hangs, or changes a very large folder. */
const PATIENCE = 10_000

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Someone else is changing the same pages, for longer than a move should wait. Has the code of Postgres' own error for that. */
export class InUse extends Error {
  code = '55P03'
  constructor() {
    super('Someone else is changing these pages')
  }
}

/** Postgres stops one of two changes that wait for each other, SQLite one that waits too long, and MongoDB the second to change a document. */
export function isBusy(error: unknown): boolean {
  for (let cause = error; typeof cause === 'object' && cause !== null; cause = (cause as { cause?: unknown }).cause) {
    if (/^(40P01|40001|55P03|SQLITE_BUSY.*|112|251)$/.test(String((cause as { code?: unknown }).code))) return true
  }
  return false
}

/** The last move into each folder, for every site in this process. */
const last = new WeakMap<object, Map<string, Promise<void>>>()

/**
 * Moves into one folder go one after the other. A move waits here before it begins a transaction: a waiting one
 * that held a connection could take the last one from the move it waits for. It goes on after a while in
 * any case, so one that hangs does not stop the others for good. They are still safe then, by the lock in the database.
 */
export async function inTurn<T>(site: object, folder: string, move: () => Promise<T>): Promise<T> {
  const moves = last.get(site) ?? new Map<string, Promise<void>>()
  last.set(site, moves)
  const before = moves.get(folder)
  let done!: () => void
  const turn = new Promise<void>((resolve) => { done = resolve })
  moves.set(folder, turn)
  try {
    if (before) {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([before, new Promise<void>((resolve) => { timer = setTimeout(resolve, PATIENCE) })])
      clearTimeout(timer)
    }
    return await move()
  } finally {
    done()
    if (moves.get(folder) === turn) moves.delete(folder)
  }
}

/** All of it or nothing, where the database has transactions. */
export async function together<T>(req: PayloadRequest, work: () => Promise<T>): Promise<T> {
  const ownsTransaction = await initTransaction(req)
  // Without transaction support Payload can leave an empty ID behind.
  if (!(await req.transactionID)) delete req.transactionID
  try {
    const result = await work()
    if (ownsTransaction) await commitTransaction(req)
    return result
  } catch (error) {
    if (ownsTransaction) await killTransaction(req)
    throw error
  }
}

/** Try until it does not throw `InUse`. The pauses are between transactions, so nobody waits for something that this request holds. */
export async function whenFree<T>(work: () => Promise<T>): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await work()
    } catch (error) {
      if (!(error instanceof InUse) || tries === TRIES) throw error
    }
    await pause(PAUSE)
  }
}
