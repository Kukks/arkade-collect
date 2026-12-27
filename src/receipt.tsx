import { useState } from 'react'
import { Camera, Check, Plus, Trash2, X } from 'lucide-react'
import { cost, parseAmount, readItems, type Bill } from './model'
import { Modal } from './ui'
import { scan } from './scan'

type Row = { name: string; price: string; people: number[]; payer?: number }
export type Table = {
  people: string[]
  includeMe: boolean
  items: Row[]
  extra: string
  money: boolean
  addresses?: string[]
}
const indices = (n: number) => Array.from({ length: n }, (_, i) => i)
export const initial: Table = {
  people: ['Me', 'Guest 1', 'Guest 2'],
  includeMe: true,
  items: [{ name: '', price: '', people: [0, 1, 2] }],
  extra: '',
  money: false,
}

export function asBill(t: Table, byItem: boolean): Bill {
  return {
    people: t.people.map((p) => p.trim()),
    includeMe: t.includeMe,
    items: byItem
      ? t.items.map((item) => ({ ...item, name: item.name.trim(), price: parseAmount(item.price, t.money) }))
      : [],
    extra: byItem ? parseAmount(t.extra || '0', t.money) : 0,
    unit: byItem && t.money ? 'money' : 'sats',
  }
}

export function People({ t, set }: { t: Table; set: (v: Table) => void }) {
  function add() {
    let n = t.people.length
    while (t.people.includes('Guest ' + n)) n++
    set({
      ...t,
      people: [...t.people, 'Guest ' + n],
      addresses: t.addresses && [...t.addresses, ''],
      items: t.items.map((item) =>
        item.people.length === t.people.length && (!t.addresses || !item.price)
          ? { ...item, people: [...item.people, t.people.length] }
          : item,
      ),
    })
  }
  function remove(i: number) {
    set({
      ...t,
      people: t.people.filter((_, k) => k !== i),
      addresses: t.addresses?.filter((_, k) => k !== i),
      items: t.items.map((item) => ({
        ...item,
        payer: item.payer === undefined || item.payer === i ? undefined : item.payer > i ? item.payer - 1 : item.payer,
        people: item.people.filter((k) => k !== i).map((k) => (k > i ? k - 1 : k)),
      })),
    })
  }
  return (
    <div className='stack compact'>
      <div className='line'>
        <span className='field-label'>People · {t.people.length}</span>
        <button type='button' className='text-btn' disabled={t.people.length >= 20} onClick={add}>
          <Plus />
          Add person
        </button>
      </div>
      <div className='people'>
        {t.people.map((name, i) => (
          <div key={i}>
            <input
              aria-label={'Person ' + (i + 1)}
              value={name}
              onFocus={(e) => e.target.select()}
              maxLength={24}
              onChange={(e) =>
                set({
                  ...t,
                  people: t.people.map((p, j) => (j === i ? e.target.value : p)),
                  addresses: t.addresses?.map((address, j) => (i === j ? '' : address)),
                })
              }
            />
            {t.people.length > 2 && !(t.includeMe && i === 0) && (
              <button type='button' className='icon' aria-label={'Remove ' + name} onClick={() => remove(i)}>
                <X />
              </button>
            )}
          </div>
        ))}
      </div>
      {!t.addresses && (
        <label className='check'>
          <input type='checkbox' checked={t.includeMe} onChange={(e) => set({ ...t, includeMe: e.target.checked })} />
          Exclude my share ({t.people[0] || 'first person'}) from the request
        </label>
      )}
    </div>
  )
}

function Import({ money, add, close }: { money: boolean; add: (rows: Row[]) => void; close: () => void }) {
  const [text, change] = useState('')
  const [progress, set] = useState<number>()
  const [error, warn] = useState('')
  const parsed = readItems(text, money)
  async function photo(file?: File) {
    if (!file) return
    set(0)
    warn('')
    try {
      change(await scan(file, set))
    } catch {
      warn('Could not read the photo. Try a clear JPEG, PNG or WebP under 16 MB, or paste the items.')
    } finally {
      set(undefined)
    }
  }
  return (
    <Modal title='Import receipt' close={close}>
      <div className='stack'>
        <p>Scan a photo or paste one item per line. Photos stay on this device. Check each amount before sharing.</p>
        <label className='secondary relative overflow-hidden'>
          <Camera />
          {progress === undefined ? 'Choose photo' : 'Reading on device · ' + progress + '%'}
          <input
            className='file-input'
            aria-label='Receipt photo'
            disabled={progress !== undefined}
            type='file'
            accept='image/jpeg,image/png,image/webp'
            onChange={(e) => photo(e.target.files?.[0])}
          />
        </label>
        {error && <p role='alert'>{error}</p>}
        <label>
          Receipt text · {money ? 'decimal prices' : 'whole sats'}
          <textarea
            rows={5}
            value={text}
            onChange={(e) => change(e.target.value)}
            placeholder={money ? 'Coffee 3.50\nBagel 6.00' : 'Coffee 3500\nBagel 6000'}
          />
        </label>
        <p className='small'>
          {parsed.length} items found ·{' '}
          {cost(
            parsed.reduce((s, n) => s + n.price, 0),
            money,
          )}
          . Enter tax and tip separately.
        </p>
        <button
          type='button'
          className='primary'
          disabled={!parsed.length || progress !== undefined}
          onClick={() =>
            add(
              parsed.map((p) => ({
                name: p.name,
                price: money ? (p.price / 100).toFixed(2) : String(p.price),
                people: [],
              })),
            )
          }
        >
          Review {parsed.length} items
        </button>
      </div>
    </Modal>
  )
}

export function Items({ t, set }: { t: Table; set: (t: Table) => void }) {
  const group = !!t.addresses
  const [show, open] = useState(false)
  const all = indices(t.people.length)
  const update = (i: number, patch: Partial<Row>) =>
    set({ ...t, items: t.items.map((row, k) => (i === k ? { ...row, ...patch } : row)) })
  function add(rows: Row[]) {
    const existing = t.items.filter((row) => row.name || row.price)
    set({ ...t, items: [...existing, ...rows.map((row) => ({ ...row, people: all }))] })
    open(false)
  }
  return (
    <div className='stack compact'>
      <div className='line'>
        <span className='field-label'>{group ? 'Expenses' : 'Receipt items'}</span>
        <button className='text-btn' type='button' onClick={() => open(true)}>
          <Camera />
          Import receipt
        </button>
      </div>
      {!group && (
        <label className='check'>
          <input type='checkbox' checked={t.money} onChange={(e) => set({ ...t, money: e.target.checked })} />
          My receipt uses decimal prices instead of sats
        </label>
      )}
      {t.money && (
        <p className='small'>Enter the full bill in sats below. Each person pays in proportion to their items.</p>
      )}
      {t.items.map((item, i) => (
        <div className='item stack compact' key={i}>
          <div className='item-line'>
            <input
              aria-label={(group ? 'Expense ' : 'Item ') + (i + 1)}
              value={item.name}
              placeholder={group ? 'e.g. Taxi' : 'Item name'}
              maxLength={48}
              onChange={(e) => update(i, { name: e.target.value })}
            />
            <input
              aria-label={'Price ' + (i + 1)}
              value={item.price}
              placeholder={t.money ? '0.00' : 'Sats'}
              inputMode={t.money ? 'decimal' : 'numeric'}
              onChange={(e) => update(i, { price: e.target.value })}
            />
            <button
              type='button'
              className='icon'
              aria-label={'Remove item ' + (i + 1)}
              onClick={() =>
                set({
                  ...t,
                  items:
                    t.items.length > 1 ? t.items.filter((_, k) => k !== i) : [{ ...initial.items[0], people: all }],
                })
              }
            >
              <Trash2 />
            </button>
          </div>
          {group && (
            <>
              <label>
                Paid by
                <select
                  aria-label={'Paid by ' + (i + 1)}
                  value={item.payer ?? ''}
                  onChange={(e) => update(i, { payer: e.target.value === '' ? undefined : Number(e.target.value) })}
                >
                  <option value=''>Choose a person</option>
                  {t.people.map((person, j) => (
                    <option key={j} value={j}>
                      {person || 'Person ' + (j + 1)}
                    </option>
                  ))}
                </select>
              </label>
              <span className='field-label'>Split between</span>
            </>
          )}
          <div className='chips'>
            {t.people.map((name, j) => {
              const chosen = item.people.includes(j)
              return (
                <button
                  type='button'
                  aria-pressed={chosen}
                  key={j}
                  onClick={() =>
                    update(i, {
                      people: chosen ? item.people.filter((p) => p !== j) : [...item.people, j].sort((a, b) => a - b),
                    })
                  }
                >
                  {chosen && <Check />}
                  {name || 'Person ' + (j + 1)}
                </button>
              )
            })}
          </div>
        </div>
      ))}
      <button
        className='secondary'
        type='button'
        disabled={t.items.length >= 50}
        onClick={() => set({ ...t, items: [...t.items, { name: '', price: '', people: all }] })}
      >
        <Plus />
        {group ? 'Add expense' : 'Add item'}
      </button>
      {!group && (
        <>
          <label>
            Tax and tip · optional
            <input
              inputMode={t.money ? 'decimal' : 'numeric'}
              value={t.extra}
              placeholder={t.money ? '0.00' : '0 sats'}
              onChange={(e) => set({ ...t, extra: e.target.value })}
            />
          </label>
          <p className='small'>Shared extras follow item totals. Whole sats add up exactly.</p>
        </>
      )}
      {show && <Import money={t.money} close={() => open(false)} add={add} />}
    </div>
  )
}
