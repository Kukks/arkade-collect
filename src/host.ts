import { ArkAddress, RestIndexerProvider } from '@arkade-os/sdk'
import { hex } from '@scure/base'
import type { EventBus } from '@arkade-os/connect'
import type { Event } from 'nostr-tools/pure'
import { id, isKey, checkInvoice, checkShare, requireValue, destination, isLightningAddress, type Draft } from './model'
import { kind, seal, read, secret, pub, now } from './wire'
import { insert, edit, book, status, type Book, type Report } from './store'
import { siteFor } from './settings'

export async function prepare(draft: Draft, recipient: { address: string; operator: string; network: string }) {
  const key = secret(),
    view = secret()
  const doc = checkInvoice({ ...draft, ...recipient, version: 1, access: id() })
  const event = seal(kind.invoice, key, pub(view), doc)
  const b: Book = {
    id: event.id,
    view,
    doc,
    created: event.created_at,
    owner: event.pubkey,
    key,
    event,
    revision: 0,
    held: {},
    released: [],
    receipts: [],
    checking: [],
    published: false,
  }
  await insert(b)
  return b
}

export async function publish(bus: EventBus, b: Book) {
  await bus.publish(b.event)
  const { b: latest } = await edit(b.id, (current) => {
    if (current.published) return false
    current.published = true
    return true
  })
  await broadcast(bus, latest)
}
const broadcast = (bus: EventBus, b: Book) => bus.publish(seal(kind.status, b.key, pub(b.view), status(b), b.id))

type Message = { access: string; slot: number; amount: number; txid?: string | null; manual?: true }
function parse(b: Book, event: Event) {
  requireValue(event.kind === kind.claim || event.kind === kind.report, 'Unsupported message')
  const data = read(event, event.kind, b.key, b.id) as Message
  requireValue(data.access === b.doc.access, 'Missing link access.')
  checkShare(b.doc, data.slot, data.amount)
  return data
}

async function claim(bus: EventBus, b: Book, event: Event, slot: number) {
  if (b.doc.mode === 'repeat' || event.created_at < now() - 45) return
  const who = event.pubkey
  const { b: latest, result } = await edit(b.id, (current) => {
    if (current.released.includes(who) || status(current).states[slot] !== 'open') return false
    current.held[slot] = { who, since: now() }
    return true
  })
  const granted = latest.held[slot]?.who === who && !latest.receipts.some((r) => r.slot === slot)
  const response = seal(kind.grant, b.key, who, { claim: event.id, granted }, b.id)
  await Promise.all([bus.publish(response), result && broadcast(bus, latest)])
}

export type Verify = (b: Book, r: Report) => Promise<boolean>

export async function matchingOutput(network: string, address: string, amount: number, txid: string, after: number) {
  const site = siteFor(network)
  if (!site || !isKey(txid) || isLightningAddress(address)) return false
  const addr = ArkAddress.decode(address)
  const scripts = [hex.encode(addr.pkScript), hex.encode(addr.subdustPkScript)]
  const { vtxos } = await new RestIndexerProvider(site.operatorUrl).getVtxos({
    outpoints: [0, 1, 2, 3].map((vout) => ({ txid, vout })),
  })
  return vtxos.some(
    (v) =>
      v.txid === txid &&
      scripts.includes(v.script) &&
      v.value === amount &&
      v.createdAt.getTime() >= (after - 1) * 1000 &&
      !v.assets?.length,
  )
}
export const checkOutput: Verify = async (b, r) =>
  !r.manual &&
  matchingOutput(b.doc.network, destination(b.doc, r.slot), r.amount, r.txid, b.held[r.slot]?.since ?? b.created)
const eligible = (b: Book, r: Report) =>
  !b.released.includes(r.who) &&
  !b.receipts.some((p) => (!r.manual && p.txid === r.txid) || p.who === r.who) &&
  (b.doc.mode === 'repeat' || (b.held[r.slot]?.who === r.who && !b.receipts.some((p) => p.slot === r.slot)))

export async function decideLightning(bus: EventBus, id: string, who: string, received: boolean) {
  const { b, result } = await edit(id, (current) => {
    const report = current.checking.find((r) => r.manual && r.who === who)
    if (!report || !eligible(current, report) || !isLightningAddress(destination(current.doc, report.slot)))
      return false
    current.checking = current.checking.filter((r) => r !== report)
    if (received) current.receipts.push(report)
    else current.released.push(who)
    delete current.held[report.slot]
    return true
  })
  if (result) await broadcast(bus, b)
  return !!result
}

export async function verifyReceipt(bus: EventBus, b: Book, r: Report, verify: Verify = checkOutput) {
  if (r.manual || isLightningAddress(destination(b.doc, r.slot)) || !eligible(b, r)) return
  const ok = await verify(b, r).catch(() => false)
  const { b: latest, result } = await edit(
    b.id,
    (current) => {
      if (!eligible(current, r)) return false
      if (!ok) {
        if (current.checking.length >= 100 || current.checking.some((x) => x.txid === r.txid)) return false
        current.checking.push(r)
      } else {
        current.checking = current.checking.filter((x) => x.txid !== r.txid && x.who !== r.who)
        current.receipts.push(r)
        delete current.held[r.slot]
      }
      return true
    },
    ok ? b.doc.operator + ':' + r.txid : undefined,
  )
  if (ok && result) await broadcast(bus, latest)
  return !ok && !!result
}

async function handle(bus: EventBus, event: Event, verify: Verify, retry: (id: string, r: Report) => void) {
  const ref = event?.tags?.[0]?.[1]
  if (!isKey(ref)) return
  const b = await book(ref)
  if (!b) return
  let data: Message
  try {
    data = parse(b, event)
  } catch {
    return
  }
  const { slot, amount, txid } = data
  const who = event.pubkey
  if (event.kind === kind.claim) return claim(bus, b, event, slot)
  if (data.manual !== undefined) {
    if (data.manual !== true || txid !== undefined || !isLightningAddress(destination(b.doc, slot))) return
    const report: Report = { slot, amount, manual: true, who, at: event.created_at }
    await edit(b.id, (current) => {
      if (!eligible(current, report) || current.checking.length >= 100 || current.checking.some((r) => r.who === who))
        return false
      current.checking.push(report)
      return true
    })
  } else if (txid === null && b.doc.mode !== 'repeat') {
    const { b: latest, result } = await edit(b.id, (current) => {
      if (
        current.released.includes(who) ||
        current.receipts.some((r) => r.who === who) ||
        current.checking.some((r) => r.who === who)
      )
        return false
      current.released.push(who)
      if (current.held[slot]?.who === who) delete current.held[slot]
      return true
    })
    if (result) await broadcast(bus, latest)
  } else if (isKey(txid)) {
    const report = { slot, amount, txid, who, at: event.created_at }
    if (await verifyReceipt(bus, b, report, verify)) retry(b.id, report)
  }
}

export function serve(bus: EventBus, ids: string[], onError: () => void, verify: Verify = checkOutput) {
  if (!ids.length) return () => {}
  let closed = false
  const timers = new Set<ReturnType<typeof setTimeout>>()
  // The payer can have a transaction ID before the indexer serves its output.
  function retry(id: string, r: Report) {
    if (closed) return
    const timer = setTimeout(() => {
      timers.delete(timer)
      void book(id)
        .then(async (current) => {
          if (!closed && current?.checking.some((p) => p.txid === r.txid)) await verifyReceipt(bus, current, r, verify)
        })
        .catch(onError)
    }, 3000)
    timers.add(timer)
  }
  const stop = bus.subscribe({ kinds: [kind.claim, kind.report], '#e': ids }, (event) => {
    if (!ids.includes(event?.tags?.[0]?.[1])) return
    void handle(bus, event, verify, retry).catch(onError)
  })
  return () => {
    closed = true
    stop()
    timers.forEach((timer) => clearTimeout(timer))
  }
}
