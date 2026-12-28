import { useEffect, useState } from 'react'
import { ArrowRight, Check, LoaderCircle, LockKeyhole, ReceiptText, Repeat, RotateCcw } from 'lucide-react'
import { cost, parseAmount, sats, shares, label, destination, isLightningAddress } from './model'
import { listen, parseLink, type Request, type Status } from './wire'
import { type Attempt, changes, current } from './store'
import { abandon, pay, sync, redirectService } from './pay'
import { network, mainnet, appUrl, checkDestination, appPage, siteFor } from './settings'
import { networkLabel } from './networks'
import { openPayment, reportLightning, verifyPayment } from './handoff'
import { alertText } from './ui'
import type { Tools } from './main'

function Receipt({ r }: { r: Request }) {
  const bill = r.doc.bill
  if (!bill?.items.length) return null
  const money = bill.unit === 'money'
  return (
    <details>
      <summary>
        View {bill.items.length} {r.doc.mode === 'group' ? 'expenses' : 'receipt items'}
      </summary>
      <ul className='rows'>
        {bill.items.map((row, i) => (
          <li key={i} className='line'>
            <span>
              {row.name}
              {r.doc.mode === 'group' && row.payer !== undefined && <small>Paid by {bill.people[row.payer]}</small>}
              <small>{row.people.map((n) => bill.people[n]).join(' · ')}</small>
            </span>
            <b>{cost(row.price, money)}</b>
          </li>
        ))}
        {bill.extra > 0 && (
          <li className='line'>
            <span>Tax and tip</span>
            <b>{cost(bill.extra, money)}</b>
          </li>
        )}
        <li className='line'>
          <span>Bill total</span>
          <b>{sats(r.doc.total)}</b>
        </li>
      </ul>
      {money && <p className='small'>Prices are weights. The organizer supplied the total in sats.</p>}
    </details>
  )
}
export function Checkout({ path, tools, clearNotice }: { path: string; tools: Tools; clearNotice: () => void }) {
  const { bus, account, connect, recipient } = tools
  const [txid, enter] = useState<string>()
  const [r, load] = useState<Request>()
  const [state, update] = useState<Status>()
  const [slot, choose] = useState(0)
  const [text, change] = useState('')
  const [order, show] = useState<Attempt>()
  const [ready, setReady] = useState(false)
  const [again, another] = useState(false)
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  useEffect(() => {
    try {
      const link = parseLink(path)
      const timer = setTimeout(
        () => warn('Request unavailable. Check the link or ask the creator to republish it.'),
        12000,
      )
      const stop = listen(
        bus,
        link,
        (req) => {
          clearTimeout(timer)
          warn('')
          load(req)
          if (!req.doc.bill) return choose(0)
          const previous = sessionStorage.getItem('collect:share:' + req.id)
          const index = previous === null ? -1 : Number(previous)
          const part = shares(req.doc)[index]
          choose(part && !part.mine ? index : -1)
        },
        update,
      )
      return () => {
        stop()
        clearTimeout(timer)
      }
    } catch {
      warn('This payment link is incomplete. Ask for the full link.')
    }
  }, [path, bus])
  useEffect(() => {
    if (!r || slot < 0) return
    let active = true
    async function refresh() {
      try {
        const a = await current(r!.id, slot)
        if (!active) return
        show(a)
        setReady(true)
        if (a && a.phase !== 'declined' && r!.doc.total === 0) change(String(a.payment.amount))
      } catch {
        warn('Browser storage is required to pay safely.')
      }
    }
    void refresh()
    changes.addEventListener('change', refresh)
    return () => {
      active = false
      changes.removeEventListener('change', refresh)
    }
  }, [r, slot])
  if (!r)
    return (
      <section className='checkout stack'>
        {error ? (
          <p role='alert'>{error}</p>
        ) : (
          <p className='flex gap-2'>
            <LoaderCircle className='spin' />
            Opening request from Nostr…
          </p>
        )}
      </section>
    )
  const { doc } = r
  const parts = shares(doc)
  const part = parts[slot]
  const amount = part?.amount || parseAmount(text)
  const sent = order?.phase === 'sent'
  const reported = order?.phase === 'reported'
  const pending = order?.phase === 'pending'
  const claiming = order?.phase === 'claiming'
  const needsSync = !!order && !order.synced && (sent || reported || order.phase === 'declined')
  const closed = state?.states[slot] === 'paid' || (state?.states[slot] === 'held' && !claiming && !pending)
  const address = part ? destination(doc, slot) : undefined
  const lightning = !!address && isLightningAddress(address)
  const canPay = !lightning && account?.info.methods.includes('ark_pay')
  const different =
    account && (account.info.arkade.operatorPubkey !== doc.operator || account.info.network !== doc.network)
  const own = !!address && recipient?.address === address
  const confirmed = reported && state?.states[slot] === 'paid'
  const redirectPending = pending && order.service === redirectService
  const direct =
    !canPay && !needsSync && !pending && (!claiming || order.service === redirectService) ? appUrl : undefined
  async function run(action: () => Promise<unknown>) {
    if (busy) return
    clearNotice()
    wait(true)
    warn('')
    try {
      await action()
    } catch (e) {
      warn(alertText(e))
    } finally {
      wait(false)
    }
  }
  function send() {
    if (!account || !r || !part) return
    void run(async () => {
      if (doc.bill) sessionStorage.setItem('collect:share:' + r.id, String(slot))
      if (!pending) await checkDestination(doc, [amount])
      const result = await pay(bus, account, r, slot, amount, again)
      another(false)
      if (result.phase === 'declined') warn('Payment declined or not sent. Check the wallet before retrying.')
    })
  }
  return (
    <section className='checkout stack'>
      <header className='text-center'>
        <div className='stamp mx-auto'>{(sent || confirmed) && !again ? <Check /> : <ReceiptText />}</div>
        <span className='eyebrow'>{label(doc.mode)}</span>
        <h1>{doc.title}</h1>
        {doc.bill && <p>Bill total · {sats(doc.total)}</p>}
      </header>
      <Receipt r={r} />
      {doc.bill && (
        <div className='stack compact'>
          <h3>{doc.mode === 'group' ? 'Choose a transfer' : 'Choose your share'}</h3>
          {parts.map((p, i) => {
            const status = p.mine
              ? 'Host'
              : state?.states[i] === 'paid'
                ? 'Paid'
                : state?.states[i] === 'held'
                  ? 'Reserved'
                  : ''
            return (
              <button
                className='part'
                key={i}
                disabled={busy || p.mine}
                aria-pressed={i === slot}
                onClick={() => {
                  if (slot === i) return
                  setReady(false)
                  clearNotice()
                  enter(undefined)
                  show(undefined)
                  choose(i)
                  warn('')
                  another(false)
                }}
              >
                <span>{p.name}</span>
                <b>
                  {status && <small>{status}</small>}
                  {sats(p.amount)}
                </b>
              </button>
            )
          })}
        </div>
      )}
      {!part ? null : (sent || reported) && !again ? (
        <div className='success stack compact'>
          <h2>
            {sent
              ? 'Payment sent'
              : confirmed
                ? 'Marked received'
                : order.synced
                  ? 'Payment reported'
                  : 'Report pending'}
          </h2>
          <strong>{sats(order.payment.amount)}</strong>
          {reported && (
            <>
              <code>{order.payment.address}</code>
              <p>
                {confirmed
                  ? 'The creator marked this request paid.'
                  : 'The recipient needs to check their wallet. Collect cannot verify Lightning payments automatically.'}
              </p>
            </>
          )}
          {order.txid && (
            <details>
              <summary>Transaction ID</summary>
              <code>{order.txid}</code>
            </details>
          )}
          {doc.mode === 'repeat' && order.synced && (
            <button
              className='secondary'
              onClick={() => {
                another(true)
                change('')
                warn('')
              }}
            >
              <Repeat />
              Pay again
            </button>
          )}
        </div>
      ) : (
        <>
          {part.amount ? (
            <div className='pay-cost'>{sats(part.amount)}</div>
          ) : (
            <label>
              Amount
              <span className='amount'>
                <input
                  inputMode='numeric'
                  aria-label='Payment amount'
                  placeholder='0'
                  value={text}
                  readOnly={busy || claiming || pending}
                  onChange={(e) => change(e.target.value)}
                />
                <span>sats</span>
              </span>
            </label>
          )}
          <div>
            <h3>
              Pay {part.creditor !== undefined ? doc.bill?.people[part.creditor] : 'to'} · {networkLabel(doc.network)}
            </h3>
            <code>{address}</code>
          </div>
          {doc.network !== network || different ? (
            <div role='alert'>
              This request uses a different network or operator.{' '}
              {doc.network !== network && siteFor(doc.network) && (
                <a className='text-btn' href={appPage('pay/' + path, doc.network)}>
                  Switch to {networkLabel(doc.network)}
                </a>
              )}
            </div>
          ) : closed ? (
            <p className='hint'>
              {state?.states[slot] === 'paid'
                ? 'This request has already been paid.'
                : 'Another payer reserved this request.'}
            </p>
          ) : own ? (
            <p className='hint'>This is your receiving wallet. Share the link with someone else to get paid.</p>
          ) : redirectPending && lightning ? (
            <div className='stack compact'>
              <p className='notice'>
                Check the address and amount in your wallet first. Only report a completed payment. The recipient will
                check their wallet before confirming.
              </p>
              <button
                className='secondary'
                disabled={busy}
                onClick={() => run(async () => sync(bus, await reportLightning(order)))}
              >
                I paid in my wallet
              </button>
              <p className='small'>This sends a report to the creator without moving money.</p>
            </div>
          ) : redirectPending ? (
            <div className='stack compact'>
              <p className='notice'>
                This payment may already have gone through. Check the original wallet. Enter its transaction ID to
                verify the payment without sending again.
              </p>
              <label>
                Transaction ID
                <input
                  autoComplete='off'
                  value={txid ?? order.reported ?? ''}
                  onChange={(e) => enter(e.target.value.trim())}
                />
              </label>
              <button
                className='secondary'
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    const result = await verifyPayment(order, txid ?? order.reported ?? '')
                    await sync(bus, result)
                  })
                }
              >
                Check payment
              </button>
            </div>
          ) : direct ? (
            <>
              <p className={mainnet ? 'notice' : 'small'}>
                {mainnet ? 'This sends real bitcoin. ' : ''}Review the address, amount and fee in Arkade Wallet.{' '}
                {doc.mode !== 'repeat' ? 'The creator needs Collect open.' : ''}
              </p>
              <button
                className='primary'
                disabled={busy || !ready || !amount}
                onClick={() =>
                  run(async () => {
                    if (doc.bill) sessionStorage.setItem('collect:share:' + r.id, String(slot))
                    await openPayment(bus, r, slot, amount, again)
                  })
                }
              >
                {busy ? 'Opening wallet…' : 'Pay ' + (amount ? sats(amount) + ' ' : '') + 'in Arkade'}
                <ArrowRight />
              </button>
              <p className='small'>
                Opens {new URL(direct).host}.{' '}
                {lightning
                  ? 'Arkade Wallet resolves this Lightning address. If it has no return option, come back here to report the payment for manual confirmation.'
                  : 'If the wallet has no return option, come back here and use Check payment with the transaction ID from your wallet.'}
              </p>
              {!lightning && !account && !recipient && !claiming && (
                <button className='secondary' onClick={connect} disabled={busy}>
                  Connect to pay
                </button>
              )}
            </>
          ) : lightning && !needsSync ? (
            <p className='hint'>Lightning payments need wallet links on this network.</p>
          ) : !account && !needsSync ? (
            <button className='primary' onClick={connect}>
              Connect to pay
              <ArrowRight />
            </button>
          ) : !canPay && !needsSync ? (
            <p className='hint'>This connection is read only. Disconnect and pair again from this page to pay.</p>
          ) : (
            !needsSync && (
              <>
                <p className='small flex items-start gap-2'>
                  <LockKeyhole />
                  Check the full address, amount and fee in your wallet.{' '}
                  {doc.mode !== 'repeat' ? 'The creator needs Collect open.' : ''}
                </p>
                <button className='primary' disabled={busy || !ready || !amount} onClick={send}>
                  {busy ? (
                    <>
                      <LoaderCircle className='spin' />
                      {claiming ? 'Reserving…' : 'Check your wallet…'}
                    </>
                  ) : pending ? (
                    <>
                      <RotateCcw />
                      Ask again with same ID
                    </>
                  ) : (
                    <>
                      Pay {amount ? sats(amount) : ''}
                      <ArrowRight />
                    </>
                  )}
                </button>
              </>
            )
          )}
          {pending && !redirectPending && !busy && (
            <p className='hint'>
              A payment may already have gone through. Check the original wallet. Asking again keeps the same payment
              ID.
            </p>
          )}
          {claiming && !busy && (
            <button className='secondary' onClick={() => run(() => abandon(bus, order))}>
              Cancel reservation
            </button>
          )}
        </>
      )}
      {needsSync && (
        <>
          <p className='hint'>The relay has not accepted the update. Sending the update again will not move funds.</p>
          <button className='secondary' disabled={busy} onClick={() => run(() => sync(bus, order))}>
            Resend update
          </button>
        </>
      )}
      {error && <p role='alert'>{error}</p>}
    </section>
  )
}
