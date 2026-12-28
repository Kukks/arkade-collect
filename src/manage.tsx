import { useState } from 'react'
import { ArrowLeft, ArrowUpRight, Check, ChevronRight, Link2, ReceiptText, RefreshCw, Share2 } from 'lucide-react'
import { CopyButton, Modal, ShowQR, addressShort } from './ui'
import { destination, label, sats, shares } from './model'
import { type Book, status } from './store'
import { decideLightning, publish, verifyReceipt } from './host'
import { shareUrl } from './wire'
import { Ticket } from './ticket'
import type { Tools } from './main'
import { mainnet } from './settings'

export function ShareProgress({ b }: { b: Book }) {
  const parts = shares(b.doc)
  const summary = status(b)
  return (
    <ul className='rows'>
      {parts.map((p, i) => (
        <li className='line' key={i}>
          <span>{p.name}</span>
          <div>
            <b>{sats(p.amount)}</b>
            <span className={'badge ' + summary.states[i]}>
              {p.mine
                ? 'Your share'
                : summary.states[i] === 'paid'
                  ? 'Paid'
                  : summary.states[i] === 'held'
                    ? 'Reserved'
                    : 'Open'}
            </span>
          </div>
        </li>
      ))}
    </ul>
  )
}

function collected(b: Book) {
  return b.receipts.reduce((s, n) => s + n.amount, 0)
}
function complete(b: Book) {
  return b.doc.mode !== 'repeat' && status(b).states.every((s) => s === 'paid')
}

export function Manage({ tools, b }: { tools: Tools; b: Book }) {
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const [reviewing, review] = useState<string>()
  const url = shareUrl(b)
  const paid = complete(b)
  const manual = b.checking.filter((r) => r.manual)
  const automatic = b.checking.length - manual.length
  const selected = manual.find((r) => r.who === reviewing)
  const parts = shares(b.doc)
  const creditor = selected && parts[selected.slot].creditor
  async function decide(received: boolean) {
    if (!selected || busy) return
    wait(true)
    warn('')
    try {
      const saved = await decideLightning(tools.bus, b.id, selected.who, received)
      if (!saved) warn('This report has already been handled. Check Activity for the latest status.')
    } catch {
      warn('Check Activity for the saved result. Republish the request to update other devices.')
    } finally {
      review(undefined)
      wait(false)
    }
  }
  async function retry() {
    wait(true)
    warn('')
    try {
      for (const r of b.checking) if (!r.manual) await verifyReceipt(tools.bus, b, r)
      await publish(tools.bus, b)
    } catch {
      warn('A relay could not be reached. Check the connection and try again.')
    } finally {
      wait(false)
    }
  }
  async function share() {
    try {
      await navigator.share({ title: b.doc.title, url })
    } catch (e) {
      if (!(e instanceof DOMException && e.name === 'AbortError')) warn('Sharing failed. Copy the link instead.')
    }
  }
  return (
    <div className='layout'>
      <section className='editor stack'>
        <div>
          <a className='text-btn' href='#activity'>
            <ArrowLeft />
            Activity
          </a>
        </div>
        <header>
          <span className={'badge ' + (paid ? 'paid' : '')}>
            {paid ? (
              <>
                <Check />
                {b.doc.mode === 'group' ? 'Settled' : 'Collected'}
              </>
            ) : !b.published ? (
              'Saved locally'
            ) : (
              label(b.doc.mode)
            )}
          </span>
          <h1 className='mt-3'>{b.doc.title}</h1>
          {mainnet && (
            <p className='small'>
              Verify the payment in your wallet before handing over goods. An output match alone cannot identify the
              payer.
            </p>
          )}
          <p>
            {sats(collected(b))} {b.doc.mode === 'group' ? 'settled' : 'received'} · {b.receipts.length}{' '}
            {b.receipts.length === 1 ? 'payment' : 'payments'}
          </p>
        </header>
        {b.doc.bill && <ShareProgress b={b} />}
        {manual.length > 0 && (
          <div className='stack compact'>
            <h3>Lightning reports</h3>
            <p className='small'>These reports need your confirmation before they count as received.</p>
            {manual.map((r) => (
              <div className='line' key={r.who}>
                <span>
                  {b.doc.bill ? parts[r.slot].name + ' · ' : ''}
                  {sats(r.amount)}
                  <small>{new Date(r.at * 1000).toLocaleString()}</small>
                </span>
                <button type='button' className='text-btn' disabled={busy} onClick={() => review(r.who)}>
                  Review payment
                </button>
              </div>
            ))}
          </div>
        )}
        {selected && (
          <Modal title='Review payment' close={() => review(undefined)}>
            <div className='stack compact'>
              <h3>{parts[selected.slot].name}</h3>
              <strong>{sats(selected.amount)}</strong>
              <code>{destination(b.doc, selected.slot)}</code>
              <p className='small'>Reported {new Date(selected.at * 1000).toLocaleString()}</p>
              <p className='notice'>
                Anyone with the link can report a payment.{' '}
                {creditor !== undefined
                  ? 'Ask ' + b.doc.bill?.people[creditor] + ' to check their wallet.'
                  : 'Check your receiving wallet.'}{' '}
                Confirm only a payment that arrived and has not already been counted.
              </p>
              <button type='button' className='primary' disabled={busy} onClick={() => decide(true)}>
                Confirm received
              </button>
              <button type='button' className='secondary' disabled={busy} onClick={() => decide(false)}>
                Dismiss report
              </button>
              {b.doc.mode !== 'repeat' && <p className='small'>Dismissing reopens this payment for someone else.</p>}
            </div>
          </Modal>
        )}
        {!paid && b.published && (
          <>
            <label>
              Share link
              <input value={url} readOnly onFocus={(e) => e.currentTarget.select()} />
            </label>
            <div className='actions'>
              <CopyButton main value={url} />
              <ShowQR value={url} />
              {typeof navigator.share === 'function' && (
                <button type='button' className='secondary' onClick={share}>
                  <Share2 />
                  Share
                </button>
              )}
            </div>
            <p className='small'>
              Anyone with this link can see{' '}
              {b.doc.bill
                ? 'names, items, receiving addresses, amounts and payment status.'
                : 'the request and its destination.'}
              {b.doc.mode !== 'repeat' ? ' Keep Collect open here to accept payments.' : ''}
            </p>
            <a className='text-btn self-start' href={url}>
              Preview checkout
              <ArrowUpRight />
            </a>
          </>
        )}
        {!b.published && <p role='alert'>Saved on this device. Publish to a Nostr relay before sharing.</p>}
        {automatic > 0 && (
          <p className='hint'>
            {automatic} payment report(s) still need a matching output from the operator. Check your wallet before
            considering them paid.
          </p>
        )}
        {b.receipts.length > 0 && (
          <div className='stack compact'>
            <h3>Receipts</h3>
            {b.receipts.map((r) => (
              <details key={r.who}>
                <summary>
                  {b.doc.bill ? parts[r.slot].name + ' · ' : ''}
                  {sats(r.amount)} · {new Date(r.at * 1000).toLocaleDateString()}
                  {r.manual && ' · Confirmed manually'}
                </summary>
                {r.manual ? (
                  <code>{destination(b.doc, r.slot)}</code>
                ) : (
                  <>
                    <code>{r.txid}</code>
                    <p className='small'>Output matched by the indexer. Check the payment in your wallet.</p>
                  </>
                )}
              </details>
            ))}
          </div>
        )}
        {error && <p role='alert'>{error}</p>}
        <button type='button' className='text-btn self-start' onClick={retry} disabled={busy}>
          <RefreshCw className={busy ? 'spin' : ''} />
          {b.published ? 'Republish and check receipts' : 'Publish request'}
        </button>
        <details>
          <summary>{b.doc.mode === 'group' ? 'Receiving addresses' : 'Receiving address'}</summary>
          {b.doc.destinations ? (
            b.doc.destinations.map(
              (address, i) =>
                address && (
                  <div key={i}>
                    {b.doc.bill?.people[i]}
                    <code>{address}</code>
                  </div>
                ),
            )
          ) : (
            <code>{b.doc.address}</code>
          )}
        </details>
      </section>
      <Ticket draft={b.doc} code={b.published ? url : undefined} paid={paid} />
    </div>
  )
}
export function Activity({ records }: { records: Book[] }) {
  return (
    <section className='narrow stack'>
      <header>
        <h1>Activity</h1>
        <p>Payment links and bills created in this browser.</p>
      </header>
      {!records.length ? (
        <div className='empty'>
          <div className='stamp'>
            <ReceiptText />
          </div>
          <h2>No requests yet</h2>
          <p>Start with a payment link or split your first bill.</p>
          <a className='primary' href='#links'>
            Create payment link
            <ArrowUpRight />
          </a>
        </div>
      ) : (
        <div className='rows'>
          {records.map((b) => (
            <a className='history' href={'#manage/' + b.id} key={b.id}>
              <span className={'stamp ' + (b.doc.bill ? 'peach' : '')}>{b.doc.bill ? <ReceiptText /> : <Link2 />}</span>
              <span className='grow min-w-0'>
                <strong>{b.doc.title}</strong>
                <small>
                  {label(b.doc.mode)} ·{' '}
                  {b.doc.mode === 'group' ? b.doc.bill?.people.length + ' people' : addressShort(b.doc.address)}
                </small>
              </span>
              <span className='text-right'>
                <strong>{sats(collected(b))}</strong>
                <small>
                  {!b.published
                    ? 'Unpublished'
                    : complete(b)
                      ? 'Paid'
                      : b.checking.length
                        ? b.checking.some((r) => r.manual)
                          ? 'Review'
                          : 'Checking'
                        : Object.keys(b.held).length
                          ? 'Reserved'
                          : b.doc.mode === 'repeat' && b.receipts.length
                            ? 'Received'
                            : 'Open'}
                </small>
              </span>
              <ChevronRight />
            </a>
          ))}
        </div>
      )}
    </section>
  )
}
