import { openDB, type DBSchema } from 'idb'
import { checkAddress, id, isId, isKey, isLightningAddress, requireValue, validAmount, type Recipient } from './model'
import { appPage, appUrl, checkDestination, network, operator } from './settings'
import { current, scope, writeAttempt, type Attempt } from './store'
import { begin, pendingPayment, redirectService } from './pay'
import { matchingOutput } from './host'
import { now, type Request } from './wire'
import type { Table } from './receipt'
import type { Group } from './group'
import type { EventBus } from '@arkade-os/connect'

export type Editor = {
  split: boolean
  title: string
  text: string
  repeat: boolean
  flex: boolean
  itemized: boolean
  table: Table
  group?: Group
}
type Intent = { action: 'connect'; editor?: Editor } | { action: 'send'; ref: string; slot: number; paymentId: string }

type Pending = Intent & { network: string; route: string; expires: number }
interface ReturnStore extends DBSchema {
  pending: { key: string; value: Pending }
}
export type Returned = { recipient?: Recipient; editor?: Editor; notice?: string; receipt?: Attempt }

export function links(wallet: string, callback: string, payment?: { address: string; amount: number }) {
  const uri = new URL(payment ? 'web+arkade://send' : 'web+arkade://connect')
  if (payment) {
    requireValue(validAmount(payment.amount), 'Enter a whole number of sats.')
    const sats = BigInt(payment.amount)
    const btc = String(sats / 100000000n) + '.' + String(sats % 100000000n).padStart(8, '0')
    const field = isLightningAddress(payment.address) ? 'lightning' : 'ark'
    uri.searchParams.set('request', 'bitcoin:?' + new URLSearchParams({ [field]: payment.address, amount: btc }))
  }
  // An older wallet ignores this field. Sending "callback" would put results in the HTTP request.
  uri.searchParams.set('callback_fragment', callback)
  const web = new URL(wallet)
  web.hash = encodeURIComponent(uri.href)
  return { web: web.href, installed: uri.href }
}

// Installed wallets may return in a new tab. Keep the checkout secret and draft on this origin.
async function returns() {
  return openDB<ReturnStore>(scope + ':returns', 1, {
    upgrade(db) {
      db.createObjectStore('pending')
    },
  })
}
const lifetime = 30 * 60
async function remember(intent: Intent, route: string) {
  const key = id()
  const db = await returns()
  try {
    const tx = db.transaction('pending', 'readwrite', { durability: 'strict' })
    let cursor = await tx.store.openCursor()
    while (cursor) {
      if (cursor.value.expires <= now()) await cursor.delete()
      cursor = await cursor.continue()
    }
    await tx.store.add({ ...intent, network, route, expires: now() + lifetime }, key)
    await tx.done
  } finally {
    db.close()
  }
  return appPage('return=' + key)
}
async function consume(key: string): Promise<Pending> {
  requireValue(isId(key), 'Invalid return link.')
  const db = await returns()
  try {
    const tx = db.transaction('pending', 'readwrite')
    const flow = await tx.store.get(key)
    requireValue(
      flow && flow.network === network && flow.expires > now(),
      'This wallet return is expired or has already been used. Open the original tab and check your wallet.',
    )
    await tx.store.delete(key)
    await tx.done
    return flow
  } finally {
    db.close()
  }
}

export async function receiveAddress(editor: Editor | undefined, installed: boolean) {
  requireValue(appUrl, 'Wallet links are unavailable on this network.')
  const route = location.hash.slice(1) || 'links'
  const callback = await remember({ action: 'connect', editor }, route)
  const url = links(appUrl, callback)
  location.assign(installed ? url.installed : url.web)
}

export async function openPayment(bus: EventBus, r: Request, slot: number, amount: number, again: boolean) {
  requireValue(appUrl, 'Wallet links are unavailable on this network.')
  const route = 'pay/' + r.id + '.' + r.view
  await checkDestination(r.doc, [amount])
  const order = await begin(bus, redirectService, r, slot, amount, again)
  const callback = await remember({ action: 'send', ref: r.id, slot, paymentId: order.payment.id }, route)
  const url = links(appUrl, callback, order.payment)
  requireValue(location.hash === '#' + route, 'Return to this request before paying.')
  await pendingPayment(order)
  location.assign(url.web)
}

export async function reportLightning(order: Attempt, txid?: string) {
  requireValue(
    order.phase === 'pending' && order.service === redirectService && isLightningAddress(order.payment.address),
    'Check your pending Lightning payment in Arkade Wallet.',
  )
  const report: Attempt = { ...order, phase: 'reported', txid }
  await writeAttempt(report, order, txid ? 'outgoing:' + network + ':' + txid : undefined)
  return report
}

export async function verifyPayment(order: Attempt, txid: string) {
  requireValue(
    order.phase === 'pending' &&
      order.service === redirectService &&
      order.started &&
      isKey(txid) &&
      !isLightningAddress(order.payment.address),
    'Check the transaction ID in Arkade Wallet.',
  )
  const { address, amount } = order.payment
  const matched = await matchingOutput(network, address, amount, txid, order.started).catch(() => false)
  requireValue(
    matched,
    'No matching payment yet. Check the transaction ID, amount and address in your wallet before checking again.',
  )
  const sent: Attempt = { ...order, phase: 'sent', txid }
  await writeAttempt(sent, order, 'outgoing:' + network + ':' + txid)
  return sent
}

async function paymentResult(flow: Extract<Intent, { action: 'send' }>, params: URLSearchParams): Promise<Returned> {
  const order = await current(flow.ref, flow.slot)
  requireValue(
    order?.payment.id === flow.paymentId && order.phase === 'pending' && order.service === redirectService,
    'This wallet response is no longer pending.',
  )
  sessionStorage.setItem('collect:share:' + flow.ref, String(flow.slot))
  if (params.size === 1 && ['denied', 'invalid'].includes(params.get('error') ?? '')) {
    const declined: Attempt = { ...order, phase: 'declined', synced: order.repeat === true }
    await writeAttempt(declined, order)
    return { receipt: declined, notice: 'Arkade Wallet declined the payment. Check your wallet before retrying.' }
  }
  const txid = params.get('txid')
  if (isLightningAddress(order.payment.address)) {
    requireValue(
      params.get('status') === 'sent' && (txid === null ? params.size === 1 : params.size === 2 && isKey(txid)),
      'Check whether the payment went through in Arkade Wallet.',
    )
    return { receipt: await reportLightning(order, txid ?? undefined) }
  }
  requireValue(
    params.size === 2 && params.get('status') === 'sent' && isKey(txid),
    'No transaction ID was returned. Check the original wallet before doing anything else.',
  )
  const reported = { ...order, reported: txid }
  await writeAttempt(reported, order)
  return { receipt: await verifyPayment(reported, txid) }
}

export async function recipientFor(address: string): Promise<Recipient> {
  requireValue(address && address.length <= 254, 'Enter an Arkade or Lightning address.')
  const op = await operator()
  const recipient = { network, operator: op.operator, address }
  checkAddress(recipient)
  return recipient
}

export function isWalletReturn() {
  return location.hash.startsWith('#return/') || new URLSearchParams(location.hash.slice(1)).has('return')
}

export async function takeReturn(): Promise<Returned> {
  const params = new URLSearchParams(location.hash.slice(1))
  const query = new URLSearchParams(location.search)
  history.replaceState(null, '', appPage('links'))
  let editor: Editor | undefined
  try {
    const [key, duplicate] = params.getAll('return')
    query.delete('network')
    requireValue(
      !query.size && isId(key) && duplicate === undefined,
      'Invalid wallet return. Open the original link and check your wallet before retrying.',
    )
    params.delete('return')
    const flow = await consume(key)
    history.replaceState(null, '', appPage(flow.route))
    if (flow.action === 'send') return await paymentResult(flow, params)
    editor = flow.editor
    if (params.get('error')) return { editor, notice: 'Address sharing was cancelled.' }
    const address = params.get('address')
    requireValue(
      address &&
        address.length <= 128 &&
        !isLightningAddress(address) &&
        isKey(params.get('pubkey')) &&
        params.size === 2,
      'The wallet returned an invalid address.',
    )
    return { editor, recipient: await recipientFor(address) }
  } catch (error) {
    return {
      editor,
      notice: error instanceof Error ? error.message : 'Could not verify the wallet response. Check your wallet.',
    }
  }
}
