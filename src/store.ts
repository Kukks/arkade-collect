import { openDB, type DBSchema } from 'idb'
import type { Event } from 'nostr-tools/pure'
import type { Payment } from '@arkade-os/connect'
import type { Request, Status } from './wire'
import { requireValue, shares } from './model'

export type Report = { who: string; slot: number; amount: number; at: number } & (
  { manual: true; txid?: never } | { manual?: false; txid: string }
)
export type Book = Request & {
  key: string
  event: Event
  revision: number
  held: Record<number, { who: string; since: number }>
  released: string[]
  receipts: Report[]
  checking: Report[]
  published: boolean
}
export type Attempt = {
  ref: string
  owner: string
  access: string
  slot: number
  service: string
  repeat?: boolean
  key: string
  payment: Payment
  phase: 'claiming' | 'pending' | 'reported' | 'sent' | 'declined'
  started?: number
  reported?: string
  txid?: string
  synced: boolean
}
interface Data extends DBSchema {
  books: { key: string; value: Book }
  attempts: { key: string; value: Attempt }
  used: { key: string; value: string }
}

let database: ReturnType<typeof openDB<Data>> | undefined
export const scope =
  'arkade-collect-v1:' + (typeof location === 'undefined' ? 'test' : new URL('.', location.href).pathname)
const db = () =>
  (database ??= openDB<Data>(scope, 1, {
    upgrade(database) {
      database.createObjectStore('books')
      database.createObjectStore('attempts')
      database.createObjectStore('used')
    },
  }))

export const changes = new EventTarget()
const channel = typeof window !== 'undefined' && 'BroadcastChannel' in window ? new BroadcastChannel(scope) : null
const update = () => changes.dispatchEvent(new Event('change'))
channel?.addEventListener('message', update)
function notify() {
  update()
  channel?.postMessage('change')
}

export const books = async () => (await (await db()).getAll('books')).sort((a, b) => b.created - a.created)
export const book = async (ref: string) => (await db()).get('books', ref)
export async function insert(b: Book) {
  await (await db()).add('books', b, b.id)
  notify()
}

export async function edit<T>(ref: string, mutate: (b: Book) => T, receipt?: string) {
  const tx = (await db()).transaction(['books', 'used'], 'readwrite', { durability: 'strict' })
  const store = tx.objectStore('books')
  const b = await store.get(ref)
  requireValue(b, 'Request is no longer available on this device.')
  if (receipt) {
    const used = tx.objectStore('used')
    if (await used.get(receipt)) return { b, result: undefined }
  }
  const result = mutate(b)
  if (result) {
    if (receipt) await tx.objectStore('used').add(ref, receipt)
    b.revision++
    await store.put(b, ref)
  }
  await tx.done
  if (result) notify()
  return { b, result }
}

export function status(b: Book): Status {
  return {
    revision: b.revision,
    count: b.receipts.length,
    states: shares(b.doc).map((part, i) => {
      if (b.doc.mode === 'repeat') return 'open'
      if (part.mine || b.receipts.some((r) => r.slot === i)) return 'paid'
      return b.held[i] ? 'held' : 'open'
    }),
  }
}
export const attemptKey = (ref: string, slot: number) => ref + ':' + slot
export const current = async (ref: string, slot: number) => (await db()).get('attempts', attemptKey(ref, slot))
export const attempts = async () => (await db()).getAll('attempts')

export async function writeAttempt(order: Attempt, previous?: Attempt, receipt?: string) {
  const key = attemptKey(order.ref, order.slot)
  const tx = (await db()).transaction(['attempts', 'used'], 'readwrite', { durability: 'strict' })
  const table = tx.objectStore('attempts')
  const old = await table.get(key)
  requireValue(
    old?.key === previous?.key &&
      old?.phase === previous?.phase &&
      old?.synced === previous?.synced &&
      old?.reported === previous?.reported,
    'Another tab changed this payment. Check the latest status.',
  )
  if (receipt) {
    const used = tx.objectStore('used')
    requireValue(!(await used.get(receipt)), 'This transaction was already used for another payment.')
    await used.add(key, receipt)
  }
  await table.put(order, key)
  await tx.done
  notify()
}
