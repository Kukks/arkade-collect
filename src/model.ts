import { ArkAddress, networks, type NetworkName } from '@arkade-os/sdk'
import { bech32, hex } from '@scure/base'

export type Item = { name: string; price: number; people: number[]; payer?: number }
export type Bill = { people: string[]; includeMe: boolean; items: Item[]; unit: 'sats' | 'money'; extra: number }
export type Draft = {
  title: string
  mode: 'once' | 'repeat' | 'split' | 'group'
  total: number
  bill?: Bill
  destinations?: string[]
}
export type Invoice = Draft & { version: 1; address: string; network: string; operator: string; access: string }
export type Share = { name: string; amount: number; mine: boolean; creditor?: number }

export const MAX_SATS = 2_100_000_000_000_000
export const isKey = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
export const isId = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{32}$/.test(s)
export const sats = (n: number) => n.toLocaleString('en-US') + ' sats'
export const id = () => hex.encode(crypto.getRandomValues(new Uint8Array(16)))
export const cost = (n: number, money: boolean) => (money ? (n / 100).toFixed(2) : sats(n))
export const label = (mode: Draft['mode']) =>
  ({ once: 'One-time', repeat: 'Reusable', split: 'Split bill', group: 'Group expenses' })[mode]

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
  requireValue(mode === 'once' || mode === 'repeat' || mode === 'split' || mode === 'group', 'Unknown request type.')
  requireValue(validAmount(total) || (mode === 'repeat' && total === 0), 'Enter a positive amount in whole sats.')
  if (mode === 'group') return settle(groupBalances(draft))
  requireValue(draft.destinations === undefined, 'Unexpected payment destinations.')
  if (mode !== 'split') {
    requireValue(bill === undefined, 'Unexpected bill details.')
    return [{ name: title, amount: total, mine: false }]
  }
  requireValue(bill, 'Missing bill.')
  const amounts = splitAmounts(bill, total)
  return bill.people.map((name, i) => {
    const mine = bill.includeMe && i === 0
    requireValue(amounts[i] > 0 || mine, 'Everyone paying needs at least one sat. Check item assignments.')
    return { name, mine, amount: amounts[i] }
  })
}

function splitAmounts(bill: Bill, total: number) {
  requireValue(
    Array.isArray(bill.people) && bill.people.length >= 2 && bill.people.length <= 20,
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
  return allocate(total, weights)
}

export function groupBalances({ bill, total }: Draft) {
  requireValue(
    bill && validAmount(total) && bill.unit === 'sats' && bill.extra === 0 && bill.includeMe === false,
    'Enter group expenses in whole sats.',
  )
  const costs = splitAmounts(bill, total)
  requireValue(bill.items.length > 0, 'Add an expense.')
  const paid = costs.map(() => 0)
  for (const { payer, price } of bill.items) {
    requireValue(
      payer !== undefined && Number.isInteger(payer) && payer >= 0 && payer < paid.length,
      'Choose who paid for each expense.',
    )
    paid[payer] += price
  }
  return bill.people.map((name, i) => ({ name, index: i, paid: paid[i], cost: costs[i], net: paid[i] - costs[i] }))
}

function settle(balances: ReturnType<typeof groupBalances>): Share[] {
  const transfers: Share[] = []
  for (;;) {
    balances.sort((a, b) => a.net - b.net || a.index - b.index)
    const from = balances[0],
      to = balances[balances.length - 1]
    if (!from.net) return transfers
    const amount = Math.min(-from.net, to.net)
    transfers.push({ name: from.name + ' → ' + to.name, amount, creditor: to.index, mine: false })
    from.net += amount
    to.net -= amount
  }
}

export function destination(doc: Invoice, slot: number): string {
  if (doc.mode !== 'group') return doc.address
  const index = shares(doc)[slot]?.creditor
  requireValue(index !== undefined && doc.destinations?.[index], 'Missing group destination.')
  return doc.destinations[index]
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
      doc.address.length <= 254,
    'Invalid payment link.',
  )
  const parts = shares(doc)
  if (doc.mode === 'group') {
    requireValue(parts.length, 'Already settled. No payments are needed.')
    const { destinations } = doc
    requireValue(
      doc.address === '' && Array.isArray(destinations) && destinations.length === doc.bill?.people.length,
      'Check the group destinations.',
    )
    const used = new Set<string>()
    for (const [i, address] of destinations.entries()) {
      if (!parts.some((p) => p.creditor === i)) {
        requireValue(address === '', 'Unexpected group destination.')
        continue
      }
      requireValue(
        typeof address === 'string' && address.length <= 254 && !used.has(address),
        'Use a different receiving address for each recipient.',
      )
      checkAddress({ network: doc.network, operator: doc.operator, address })
      used.add(address)
    }
  } else checkAddress(doc)
  return doc
}

export type Recipient = Pick<Invoice, 'address' | 'network' | 'operator'>

export function isLightningAddress(value: string) {
  if (value.length > 254 || !/^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z][a-z0-9-]+$/.test(value)) return false
  const [name, domain] = value.split('@')
  return (
    name !== '.' &&
    name !== '..' &&
    domain
      .split('.')
      .every((part) => part.length > 0 && part.length <= 63 && !part.startsWith('-') && !part.endsWith('-'))
  )
}

function lightningAddress(value: string) {
  if (/^lnurl1/i.test(value) && !value.includes('@')) {
    const { prefix, words } = bech32.decode(value as `lnurl1${string}`, 1023)
    const url = new TextDecoder().decode(bech32.fromWords(words))
    const match = /^https:\/\/([a-z0-9.-]+)\/\.well-known\/lnurlp\/([a-z0-9._+-]+)$/.exec(url)
    requireValue(prefix === 'lnurl' && match, 'Paste a reusable Lightning address.')
    value = match[2] + '@' + match[1]
  }
  const address = value.toLowerCase()
  requireValue(/^[!-~]+$/.test(value) && isLightningAddress(address), 'Use a Lightning address like name@example.com.')
  return address
}

export function receivingAddress(value: string) {
  const raw = value.trim()
  requireValue(raw.length <= 2048 && !/\s/.test(raw), 'Check the receiving address.')
  if (!/^bitcoin:/i.test(raw)) {
    if (/^(lightning:|lnurl1)/i.test(raw) || raw.includes('@')) return lightningAddress(raw.replace(/^lightning:/i, ''))
    return raw
  }
  const uri = new URL(raw)
  const params = new URLSearchParams()
  uri.searchParams.forEach((v, k) => params.append(k.toLowerCase(), v))
  const ark = params.get('ark')
  requireValue(
    !raw.toLowerCase().startsWith('bitcoin://') &&
      !raw.includes('#') &&
      params.getAll('ark').length <= 1 &&
      params.getAll('lightning').length <= 1 &&
      !params.has('assetid') &&
      !Array.from(params.keys()).some((key) => key.startsWith('req-')),
    'Use a Bitcoin receive link with an Arkade or Lightning address.',
  )
  if (ark === null) return lightningAddress(params.get('lightning') ?? '')
  requireValue(ark && !ark.includes('@'), 'Check the Arkade address in this link.')
  return ark
}

export function checkAddress(doc: Recipient) {
  if (isLightningAddress(doc.address)) {
    requireValue(
      !doc.address.endsWith('@lnurl.mutinynet.arkade.sh') || doc.network === 'mutinynet',
      'Use this Lightning address on Mutinynet.',
    )
    return
  }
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
