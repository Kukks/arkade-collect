import { useState } from 'react'
import { ArrowRight, CircleDot, Infinity as Repeat, Link2, Users, List, LoaderCircle } from 'lucide-react'
import { asBill, initial, Items, People } from './receipt'
import { parseAmount, shares, type Draft } from './model'
import { Ticket } from './ticket'
import { alertText } from './ui'
import { prepare, publish } from './host'
import type { Tools } from './main'

export function Create({ split, tools }: { split: boolean; tools: Tools }) {
  const [title, name] = useState('')
  const [text, change] = useState('')
  const [repeat, reuse] = useState(false)
  const [flex, choose] = useState(false)
  const [itemized, byItem] = useState(false)
  const [table, setTable] = useState(initial)
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const bill = split ? asBill(table, itemized) : undefined
  const flexible = !split && repeat && flex
  const sumItems = bill && itemized && !table.money
  const total = flexible ? 0 : sumItems ? bill.items.reduce((s, i) => s + i.price, bill.extra) : parseAmount(text)
  const draft: Draft = { title: title.trim(), total, mode: split ? 'split' : repeat ? 'repeat' : 'once', bill }
  const { account, connect, bus } = tools
  const type = split ? 'bill' : 'payment link'
  async function submit() {
    if (busy) return
    warn('')
    try {
      if (!flexible && total === 0) throw new Error('Enter a positive amount in whole sats.')
      shares(draft)
      if (!account) {
        connect()
        return
      }
      wait(true)
      const { payoutAddress, operatorPubkey, network } = account.info.arkade
      const saved = await prepare(draft, { address: payoutAddress, network, operator: operatorPubkey })
      try {
        await publish(bus, saved)
      } catch {
        /* The local request can be published again. */
      }
      location.hash = 'manage/' + saved.id
    } catch (e) {
      warn(alertText(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className='layout'>
      <form
        className='editor'
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
        onChange={() => warn('')}
      >
        <header>
          <h1>{split ? 'Split a bill' : 'Payment links'}</h1>
          <p>
            {split
              ? 'Settle up equally or assign each item to the people who shared it.'
              : 'Request sats with a link you can send anywhere.'}
          </p>
        </header>
        <div className='stack form-body'>
          <div className='choices'>
            {split ? (
              <>
                <button type='button' aria-pressed={!itemized} onClick={() => byItem(false)}>
                  <Users />
                  Split equally
                </button>
                <button type='button' aria-pressed={itemized} onClick={() => byItem(true)}>
                  <List />
                  By item
                </button>
              </>
            ) : (
              <>
                <button type='button' aria-pressed={!repeat} onClick={() => reuse(false)}>
                  <CircleDot />
                  One-time
                </button>
                <button type='button' aria-pressed={repeat} onClick={() => reuse(true)}>
                  <Repeat />
                  Reusable
                </button>
              </>
            )}
          </div>
          <label>
            {split ? 'Bill name' : 'What’s it for?'}
            <input
              placeholder={split ? 'e.g. Dinner at Luca’s' : 'e.g. Coffee beans'}
              value={title}
              onChange={(e) => name(e.target.value)}
              maxLength={64}
            />
          </label>
          {split && <People t={table} set={setTable} />}
          {split && itemized && <Items t={table} set={setTable} />}
          {!flexible && (
            <div className='stack compact'>
              <label>
                {split ? 'Bill total' : 'Amount'}
                <span className='amount'>
                  <input
                    aria-label={split ? 'Bill total' : 'Amount'}
                    inputMode='numeric'
                    placeholder='0'
                    maxLength={16}
                    readOnly={!!sumItems}
                    value={sumItems ? (Number.isSafeInteger(total) ? String(total) : '') : text}
                    onChange={(e) => change(e.target.value)}
                  />
                  <span>sats</span>
                </span>
              </label>
              {!split && (
                <div className='chips presets'>
                  {[500, 1000, 5000, 10000].map((value) => (
                    <button
                      key={value}
                      type='button'
                      aria-pressed={total === value}
                      onClick={() => change(String(value))}
                    >
                      {value.toLocaleString('en-US')}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {repeat && !split && (
            <label className='check'>
              <input type='checkbox' checked={flex} onChange={(e) => choose(e.target.checked)} />
              Let the payer choose the amount
            </label>
          )}
          <div className='hint'>
            {draft.mode === 'repeat' ? <Repeat /> : <Link2 />}
            <p>
              {draft.mode === 'repeat'
                ? 'Anyone can pay this link more than once, even while you’re offline.'
                : (split ? 'Each share can be paid once. ' : 'This link accepts one payment. ') +
                  'Keep Collect open on this device to accept ' +
                  (split ? 'payments.' : 'it.')}
            </p>
          </div>
          {error && <p role='alert'>{error}</p>}
          <button className='primary' disabled={busy}>
            {busy ? (
              <>
                <LoaderCircle className='spin' />
                Publishing…
              </>
            ) : (
              <>
                Create {type}
                <ArrowRight />
              </>
            )}
          </button>
        </div>
      </form>
      <Ticket draft={draft} />
    </div>
  )
}
