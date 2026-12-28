import { useState } from 'react'
import { groupBalances, sats, id, isId, type Draft } from './model'
import { initial, type Table } from './receipt'
import { network } from './settings'
import { scope } from './store'

export type Group = { id: string; title: string; table: Table }
const key = scope + ':group:' + network
export function loadGroup(): Group {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (
      isId(saved?.id) &&
      typeof saved.title === 'string' &&
      Array.isArray(saved.table?.addresses) &&
      Array.isArray(saved.table.people) &&
      saved.table.people.length === saved.table.addresses.length &&
      Array.isArray(saved.table.items) &&
      saved.table.items.every((i: { people: unknown }) => Array.isArray(i?.people))
    )
      return saved
  } catch {
    /* The editor also works without storage. */
  }
  return {
    id: id(),
    title: '',
    table: { ...initial, includeMe: false, people: ['Alex', 'Sam', 'Jo'], addresses: ['', '', ''] },
  }
}

export function forgetGroup(group: Group) {
  if (JSON.parse(localStorage.getItem(key) ?? 'null')?.id === group.id) localStorage.removeItem(key)
}

export function Balances({
  draft,
  group,
  set,
  own,
}: {
  draft: Draft
  group: Group
  set: (group: Group) => void
  own?: string
}) {
  const [saved, mark] = useState<Group>()
  const [error, warn] = useState(false)
  const [reset, confirmReset] = useState(false)
  const { table } = group
  let balances
  try {
    balances = groupBalances(draft)
  } catch {
    /* Incomplete expense. */
  }
  function change(index: number, address: string) {
    set({ ...group, table: { ...table, addresses: table.addresses?.map((a, i) => (i === index ? address : a)) } })
  }
  return (
    <>
      <div className='stack compact'>
        <button
          type='button'
          className='secondary'
          onClick={() => {
            try {
              localStorage.setItem(key, JSON.stringify(group))
              mark(group)
              warn(false)
            } catch {
              warn(true)
            }
          }}
        >
          {saved === group ? 'Draft saved' : 'Save group draft'}
        </button>
        <button
          type='button'
          className='text-btn self-start'
          onClick={() => {
            if (!reset) return confirmReset(true)
            try {
              forgetGroup(group)
              set(loadGroup())
              confirmReset(false)
              warn(false)
            } catch {
              warn(true)
            }
          }}
        >
          {reset ? 'Discard this group and start over' : 'Start over'}
        </button>
        {reset && (
          <button className='text-btn self-start' type='button' onClick={() => confirmReset(false)}>
            Keep editing
          </button>
        )}
        {error ? (
          <p role='alert'>Could not save this draft on this device.</p>
        ) : (
          <p className='small'>
            Keep one draft on this device per network. Come back to Group to continue before sharing.
          </p>
        )}
      </div>
      {balances && (
        <div className='stack'>
          <div>
            <div className='line'>
              <h3>Balances</h3>
              <b>{sats(draft.total)} spent</b>
            </div>
            <ul className='rows'>
              {balances.map((b) => (
                <li key={b.index} className='line'>
                  <span>
                    {b.name}
                    <small>
                      Paid {sats(b.paid)} · Share {sats(b.cost)}
                    </small>
                  </span>
                  <b>{b.net === 0 ? 'Even' : (b.net > 0 ? 'Gets ' : 'Owes ') + sats(Math.abs(b.net))}</b>
                </li>
              ))}
            </ul>
          </div>
          {balances.every((b) => b.net === 0) ? (
            <p role='status'>Everyone is even. No payments needed.</p>
          ) : (
            <p>
              Check each person’s Arkade address, Lightning address or unified link. Confirm Lightning payments with
              each recipient.
            </p>
          )}
          {balances
            .filter((b) => b.net > 0)
            .map(({ index, name }) => (
              <div key={index} className='stack compact'>
                <label>
                  {name}’s receiving address
                  <input
                    spellCheck={false}
                    autoComplete='off'
                    maxLength={2048}
                    value={table.addresses?.[index] ?? ''}
                    placeholder='Address or unified link'
                    onChange={(e) => change(index, e.target.value)}
                  />
                </label>
                {own && (
                  <button className='text-btn self-start' type='button' onClick={() => change(index, own)}>
                    Use my wallet for {name}
                  </button>
                )}
              </div>
            ))}
        </div>
      )}
    </>
  )
}
