import { ConnectError, isSettled, type Connection, type EventBus } from '@arkade-os/connect'
import { id, checkShare, requireValue, isKey, destination, shares, isLightningAddress } from './model'
import { type Request, kind, seal, read, secret, now } from './wire'
import { current, writeAttempt, type Attempt } from './store'

export type Wallet = Pick<Connection, 'pay' | 'info'> & { service: string }

async function reserve(bus: EventBus, a: Attempt) {
  const {
    access,
    slot,
    payment: { amount },
    owner,
    ref,
    key,
  } = a
  const ask = seal(kind.claim, key, owner, { access, slot, amount }, ref)
  let stop = () => {}
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error('No response yet. Ask the creator to open Collect, then retry.')),
        15000,
      )
      stop = bus.subscribe({ kinds: [kind.grant], authors: [owner], '#e': [ref] }, (e) => {
        try {
          const reply = read(e, kind.grant, key, ref, owner) as { claim: string; granted: boolean }
          if (reply.claim !== ask.id) return
          if (reply.granted === true) resolve()
          else reject(new Error('Someone already reserved or paid this share.'))
        } catch {
          /* Replies to other payers share the same request ID. */
        }
      })
      bus.publish(ask).catch(() => reject(new Error('Relay unavailable. Check your connection and retry.')))
    })
  } finally {
    clearTimeout(timer)
    stop()
  }
}

export async function sync(bus: EventBus, a: Attempt) {
  if (a.synced || (a.phase !== 'sent' && a.phase !== 'reported' && a.phase !== 'declined')) return
  const {
    access,
    slot,
    payment: { amount },
    owner,
    ref,
    key,
  } = a
  const result = a.phase === 'reported' ? { manual: true } : { txid: a.txid ?? null }
  const event = seal(kind.report, key, owner, { access, slot, amount, ...result }, ref)
  await bus.publish(event)
  await writeAttempt({ ...a, synced: true }, a)
}

export async function abandon(bus: EventBus, a: Attempt) {
  requireValue(a.phase === 'claiming', 'Check the wallet before retrying.')
  const closed: Attempt = { ...a, phase: 'declined' }
  await writeAttempt(closed, a)
  await sync(bus, closed)
}

export const redirectService = 'arkade-wallet-app-link'

export async function begin(bus: EventBus, service: string, r: Request, slot: number, amount: number, again: boolean) {
  checkShare(r.doc, slot, amount)
  const address = destination(r.doc, slot)
  requireValue(
    service === redirectService || !isLightningAddress(address),
    'Open Arkade Wallet to pay a Lightning address.',
  )
  const last = await current(r.id, slot)
  const retry = last && (last.phase === 'pending' || last.phase === 'claiming')
  let order: Attempt
  if (retry) {
    requireValue(
      service !== redirectService || last.phase !== 'pending',
      'Check the wallet for the previous payment first.',
    )
    requireValue(
      last.service === service && last.payment.amount === amount && last.payment.address === address,
      'Recover this payment with the original connection. Check its wallet history before doing anything else.',
    )
    order = last
  } else {
    requireValue(
      !last || (last.synced && (last.phase === 'declined' || (r.doc.mode === 'repeat' && again))),
      'Review the previous payment first.',
    )
    order = {
      ref: r.id,
      owner: r.owner,
      access: r.doc.access,
      slot,
      key: secret(),
      service,
      repeat: r.doc.mode === 'repeat',
      phase: 'claiming',
      synced: false,
      payment: {
        id: id(),
        amount,
        address,
        label: (
          'Collect - ' +
          r.doc.title +
          (r.doc.bill ? ' / ' + shares(r.doc)[slot].name.replace(' → ', ' to ') : '')
        )
          .slice(0, 128)
          .replace(/[^\x20-\x7e]/g, '?'),
      },
    }
    await writeAttempt(order, last)
  }
  if (order.phase === 'claiming') {
    if (r.doc.mode !== 'repeat') await reserve(bus, order)
  }
  return order
}

export async function pendingPayment(order: Attempt) {
  const pending: Attempt = { ...order, phase: 'pending', started: now() }
  await writeAttempt(pending, order)
  return pending
}

export async function pay(bus: EventBus, wallet: Wallet, r: Request, slot: number, amount: number, again = false) {
  const {
    info: { arkade },
    service,
  } = wallet
  requireValue(
    arkade.operatorPubkey === r.doc.operator && arkade.network === r.doc.network,
    'Wallet and request use different operators.',
  )
  const address = destination(r.doc, slot)
  requireValue(!isLightningAddress(address), 'Open Arkade Wallet to pay a Lightning address.')
  requireValue(arkade.payoutAddress !== address, 'Choose a different wallet to pay this request.')
  const last = await begin(bus, service, r, slot, amount, again)
  const order = last.phase === 'claiming' ? await pendingPayment(last) : last
  let final: Attempt
  try {
    const txid = await wallet.pay(order.payment)
    requireValue(isKey(txid), 'Invalid payment reply.')
    final = { ...order, txid, phase: 'sent' }
  } catch (error) {
    const refused =
      isSettled(error) ||
      (last?.phase !== 'pending' &&
        error instanceof ConnectError &&
        ['UNAUTHORIZED', 'RESTRICTED'].includes(error.code))
    if (!refused)
      throw new Error(
        'Payment status unknown. Check your wallet or ask again on this connection with the same payment ID.',
      )
    final = { ...order, phase: 'declined', synced: r.doc.mode === 'repeat' }
  }
  await writeAttempt(final, order)
  await sync(bus, final).catch(() => {})
  return final
}
