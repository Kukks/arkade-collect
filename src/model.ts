import { ArkAddress, networks, type NetworkName } from '@arkade-os/sdk'
import { hex } from '@scure/base'

export type Item = { name: string; price: number; people: number[] }
export type Bill = { people: string[]; includeMe: boolean; items: Item[]; unit: 'sats' | 'money'; extra: number }
export type Draft = { title: string; mode: 'once' | 'repeat' | 'split'; total: number; bill?: Bill }
export type Invoice = Draft & { version: 1; address: string; network: string; operator: string; access: string }
export type Share = { name: string; amount: number; mine: boolean }

export const MAX_SATS = 2_100_000_000_000_000
export const isKey = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
export const isId = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s)
export const sats = (n: number) => n.toLocaleString('en-US') + ' sats'
export const id = () => hex.encode(crypto.getRandomValues(new Uint8Array(16)))
export const cost = (n: number, money: boolean) => (money ? (n / 100).toFixed(2) : sats(n))
export const label = (mode: Draft['mode']) => ({ once: 'One-time', repeat: 'Reusable', split: 'Split bill' })[mode]

export function requireValue(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export function parseAmount(text: string, money = false): number {
  const match = (money ? /^(\d{1,16})(?:[.,](\d{1,2}))?$/ : /^(\d{1,16})$/).exec(text.trim())
  if (!match) return NaN
  const value = Number(match[1]) * (money ? 100 : 1) + Number((match[2] ?? '').padEnd(2, '0'))
  return value <= MAX_SATS && Number.isSafeInteger(value) ? value : NaN
}

export const validAmount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_SATS

function validName(value: unknown, max: number) {
  return (
    typeof value === 'string' &&
    value.trim() !== '' &&
    value.length <= max &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)
  )
}

export function allocate(amount: number, weights: (number | bigint)[]): number[] {
  const sum = weights.reduce<bigint>((s, n) => s + BigInt(n), 0n)
  requireValue(sum > 0n, 'Choose at least one person.')
  const scaled = weights.map((n) => BigInt(amount) * BigInt(n))
  const result = scaled.map((n) => Number(n / sum))
  const rest = amount - result.reduce((s, n) => s + n, 0)
  const order = weights.map((_, i) => i).sort((a, b) => Number((scaled[b] % sum) - (scaled[a] % sum)))
  for (const i of order.slice(0, rest)) result[i]++
  return result
}

export function shares(draft: Draft): Share[] {
  const { title, mode, total, bill } = draft
  requireValue(validName(title, 64), 'Give this request a title.')
  requireValue(mode === 'once' || mode === 'repeat' || mode === 'split', 'Unknown request type.')
  requireValue(validAmount(total) || (mode === 'repeat' && total === 0), 'Enter a positive amount in whole sats.')
  if (mode !== 'split') {
    requireValue(bill === undefined, 'Unexpected bill details.')
    return [{ name: title, amount: total, mine: false }]
  }
  requireValue(
    bill && Array.isArray(bill.people) && bill.people.length >= 2 && bill.people.length <= 20,
    'Add between 2 and 20 people.',
  )
  const { people, includeMe, items, unit, extra } = bill
  requireValue(typeof includeMe === 'boolean' && (unit === 'sats' || unit === 'money'), 'Invalid split.')
  requireValue(
    people.every((p) => validName(p, 24)),
    'Give everyone a name.',
  )
  requireValue(
    new Set(people.map((p) => p.trim().toLowerCase())).size === people.length,
    'Give everyone a different name.',
  )
  requireValue(Array.isArray(items) && items.length <= 50, 'Use up to 50 items.')
  requireValue(extra === 0 || validAmount(extra), 'Enter a valid tip or extra.')
  // Use one integer scale divisible by every possible group size. Only round after summing all items.
  const scale = people.reduce((n, _, i) => n * BigInt(i + 1), 1n)
  const weights: bigint[] = people.map(() => (items.length ? 0n : 1n))
  let sum = extra
  for (const item of items) {
    requireValue(
      validName(item.name, 48) && validAmount(item.price),
      'Enter a name and a positive price for each item.',
    )
    requireValue(
      Array.isArray(item.people) &&
        item.people.length > 0 &&
        item.people.length <= people.length &&
        new Set(item.people).size === item.people.length &&
        item.people.every((i) => Number.isInteger(i) && i >= 0 && i < people.length),
      'Assign each item to at least one person.',
    )
    const part = (BigInt(item.price) * scale) / BigInt(item.people.length)
    item.people.forEach((p) => {
      weights[p] += part
    })
    sum += item.price
  }
  requireValue(
    sum <= MAX_SATS && (items.length ? unit === 'money' || sum === total : extra === 0 && unit === 'sats'),
    'Check the bill total.',
  )
  const amounts = allocate(total, weights)
  return people.map((name, i) => {
    const mine = includeMe && i === 0
    requireValue(amounts[i] > 0 || mine, 'Everyone paying needs at least one sat. Check item assignments.')
    return { name, mine, amount: amounts[i] }
  })
}

export function checkInvoice(value: unknown): Invoice {
  const doc = value as Invoice
  requireValue(
    doc?.version === 1 &&
      isId(doc.access) &&
      isKey(doc.operator) &&
      typeof doc.network === 'string' &&
      Object.hasOwn(networks, doc.network) &&
      typeof doc.address === 'string' &&
      doc.address.length <= 128,
    'Invalid payment link.',
  )
  checkAddress(doc)
  shares(doc)
  return doc
}

export type Recipient = Pick<Invoice, 'address' | 'network' | 'operator'>
export function receivingAddress(value: string) {
  const raw = value.trim()
  if (!/^bitcoin:/i.test(raw)) return raw
  const uri = new URL(raw)
  const [address, duplicate] = uri.searchParams.getAll('ark')
  requireValue(
    !uri.host &&
      !uri.hash &&
      address &&
      duplicate === undefined &&
      !uri.searchParams.has('assetid') &&
      !Array.from(uri.searchParams.keys()).some((key) => key.startsWith('req-')),
    'Use a Bitcoin receive link with one Arkade address.',
  )
  return address
}

export function checkAddress(doc: Recipient) {
  const addr = ArkAddress.decode(doc.address)
  requireValue(
    addr.version === 0 &&
      addr.encode() === doc.address &&
      hex.encode(addr.serverPubKey) === doc.operator &&
      addr.hrp === networks[doc.network as NetworkName].hrp,
    'The address does not match the operator.',
  )
}

export function checkShare(doc: Invoice, slot: number, amount: number) {
  const share = shares(doc)[slot]
  requireValue(
    Number.isInteger(slot) &&
      share &&
      !share.mine &&
      validAmount(amount) &&
      (share.amount === amount || (doc.mode === 'repeat' && doc.total === 0)),
    'Choose an unpaid share and check the amount.',
  )
}

export function readItems(text: string, money: boolean) {
  return text.split(/\r?\n/).flatMap((line) => {
    const found = line.trim().match(/^(.{1,48}?)\s+[$€£]?\s*([0-9]+(?:[.,][0-9]{1,2})?)\s*(?:sats?)?$/i)
    if (
      !found ||
      /^(?:(?:sub\s*)?total|grand total|tip|tax|vat|change|cash|balance|amount due|paid|card)\b/i.test(found[1])
    )
      return []
    const price = parseAmount(found[2], money)
    return validAmount(price) ? [{ name: found[1].trim(), price }] : []
  })
}
