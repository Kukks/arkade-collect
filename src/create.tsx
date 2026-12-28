import { useState, useEffect } from 'react'
import { appUrl, checkDestination } from './settings'
import {
  ArrowRight,
  CircleDot,
  Infinity as Repeat,
  Link2,
  Users,
  List,
  LoaderCircle,
  ArrowLeftRight,
} from 'lucide-react'
import { asBill, initial, Items, People } from './receipt'
import { isLightningAddress, parseAmount, receivingAddress, shares, type Draft } from './model'
import { Balances, forgetGroup, loadGroup } from './group'
import { Ticket } from './ticket'
import { alertText } from './ui'
import { prepare, publish } from './host'
import type { Tools } from './main'

export function Create({ split, tools }: { split: boolean; tools: Tools }) {
  const { editor } = tools
  const restored = editor.current?.split === split ? editor.current : undefined
  const [title, name] = useState(restored?.title ?? '')
  const [text, change] = useState(restored?.text ?? '')
  const [repeat, reuse] = useState(restored?.repeat ?? false)
  const [flex, choose] = useState(restored?.flex ?? false)
  const [itemized, byItem] = useState(restored?.itemized ?? false)
  const [table, setTable] = useState(restored?.table ?? initial)
  const [group, setGroup] = useState(() => restored?.group ?? loadGroup())
  const [grouped, showGroup] = useState(!!restored?.group)
  const data = grouped ? group.table : table
  const update = (next: typeof table) => (grouped ? setGroup({ ...group, table: next }) : setTable(next))
  useEffect(() => {
    editor.current = { split, title, text, repeat, flex, itemized, table, group: grouped ? group : undefined }
    return () => {
      editor.current = undefined
    }
  }, [editor, split, title, text, repeat, flex, itemized, table, group, grouped])
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const bill = split ? asBill(data, grouped || itemized) : undefined
  const flexible = !split && repeat && flex
  const sumItems = bill && (grouped || itemized) && !data.money
  const total = flexible ? 0 : sumItems ? bill.items.reduce((s, i) => s + i.price, bill.extra) : parseAmount(text)
  const draft: Draft = {
    title: (grouped ? group.title : title).trim(),
    total,
    mode: grouped ? 'group' : split ? 'split' : repeat ? 'repeat' : 'once',
    bill,
  }
  const { recipient, connect, bus } = tools
  const type = grouped ? 'settlement' : split ? 'bill' : 'payment link'
  async function submit() {
    if (busy) return
    warn('')
    try {
      if (!flexible && total === 0) throw new Error('Enter a positive amount in whole sats.')
      const parts = shares(draft)
      if (grouped) {
        if (!parts.length) throw new Error('Already settled. No payments needed.')
        draft.destinations = data.people.map((person, i) => {
          if (!parts.some((p) => p.creditor === i)) return ''
          const value = data.addresses?.[i]?.trim()
          if (!value) throw new Error('Enter a receiving address for ' + person + '.')
          return receivingAddress(value)
        })
      } else if (!recipient) {
        connect()
        return
      }
      const addresses = draft.destinations ?? [recipient!.address]
      if (!appUrl && addresses.some(isLightningAddress))
        throw new Error('Lightning payments need wallet links on this network.')
      wait(true)
      const op = await checkDestination(
        grouped ? undefined : recipient,
        flexible ? [] : parts.filter((p) => !p.mine).map((p) => p.amount),
      )
      const saved = await prepare(draft, { ...op, address: grouped ? '' : recipient!.address })
      if (grouped) {
        try {
          forgetGroup(group)
        } catch {
          /* The settlement is already saved. */
        }
      }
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
          <h1>{grouped ? 'Group expenses' : split ? 'Split a bill' : 'Payment links'}</h1>
          <p>
            {grouped
              ? 'Record who paid and who shared each expense. Settle the difference in sats.'
              : split
                ? 'Settle up equally or assign each item to the people who shared it.'
                : 'Request sats with a link you can send anywhere.'}
          </p>
        </header>
        <div className='stack form-body'>
          <div className={split ? 'choices split-modes' : 'choices'}>
            {split ? (
              <>
                <button
                  type='button'
                  aria-pressed={!grouped && !itemized}
                  onClick={() => {
                    showGroup(false)
                    byItem(false)
                  }}
                >
                  <Users />
                  Split equally
                </button>
                <button
                  type='button'
                  aria-pressed={!grouped && itemized}
                  onClick={() => {
                    showGroup(false)
                    byItem(true)
                  }}
                >
                  <List />
                  By item
                </button>
                <button type='button' aria-pressed={grouped} onClick={() => showGroup(true)}>
                  <ArrowLeftRight />
                  Group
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
            {grouped ? 'Group name' : split ? 'Bill name' : 'What’s it for?'}
            <input
              placeholder={grouped ? 'e.g. Weekend in Lisbon' : split ? 'e.g. Dinner at Luca’s' : 'e.g. Coffee beans'}
              value={grouped ? group.title : title}
              onChange={(e) => (grouped ? setGroup({ ...group, title: e.target.value }) : name(e.target.value))}
              maxLength={64}
            />
          </label>
          {split && <People t={data} set={update} />}
          {split && (grouped || itemized) && <Items t={data} set={update} />}
          {grouped && <Balances draft={draft} group={group} set={setGroup} own={recipient?.address} />}
          {!grouped && !flexible && (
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
