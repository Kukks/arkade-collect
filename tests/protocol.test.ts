import 'fake-indexeddb/auto'
import { describe, it, expect, vi } from 'vitest'
import type { Event } from 'nostr-tools/pure'
import { matchFilter } from 'nostr-tools/filter'
import { ArkAddress, networks } from '@arkade-os/sdk'
import { ConnectError, type EventBus, type Info } from '@arkade-os/connect'
import { bech32, hex } from '@scure/base'
import {
  allocate,
  shares,
  parseAmount,
  readItems,
  groupBalances,
  destination,
  receivingAddress,
  checkAddress,
  type Bill,
  type Draft,
} from '../src/model'
import { book, current, status } from '../src/store'
import { prepare, publish, serve } from '../src/host'
import { decodeInvoice, secret, pub, kind, listen } from '../src/wire'
import { pay, sync, type Wallet } from '../src/pay'
import { configuration } from '../src/networks'
import { links } from '../src/handoff'

describe('wallet links', () => {
  it('only converts LNURL codes for reusable Lightning addresses', () => {
    const code = (url: string) => bech32.encode('lnurl', bech32.toWords(new TextEncoder().encode(url)), 1023)
    const url = 'https://pay.example/.well-known/lnurlp/coffee'
    expect(receivingAddress(code(url).toUpperCase())).toBe('coffee@pay.example')
    expect(receivingAddress('bitcoin:?lightning=' + code(url))).toBe('coffee@pay.example')
    for (const other of [
      url + '?id=123',
      url.replace('https:', 'http:'),
      url.replace('/.well-known/lnurlp/', '/session/'),
    ]) {
      expect(() => receivingAddress('lightning:' + code(other))).toThrow()
    }
  })

  it('keeps Lightning destinations out of ark_pay even with a paired wallet', async () => {
    const { bus, events } = relay()
    const account = wallet()
    const request = await prepare(draft, { ...recipient, address: 'alex@pay.example' })
    await expect(pay(bus, account, request, 0, draft.total)).rejects.toThrow('Open Arkade Wallet')
    expect(account.pay).not.toHaveBeenCalled()
    expect(events).toHaveLength(0)
    expect(await current(request.id, 0)).toBeUndefined()
  })
  it('accepts a Lightning address from Receive, a Lightning URI or a unified Bitcoin link', () => {
    const alias = 'coffee+tips@lnurl.mutinynet.arkade.sh'
    for (const input of [
      alias,
      ' LIGHTNING:' + alias.toUpperCase(),
      'bitcoin:?LIGHTNING=' + encodeURIComponent(alias),
    ]) {
      const address = receivingAddress(input)
      expect(address).toBe(alias)
      expect(() => checkAddress({ network: 'mutinynet', operator, address })).not.toThrow()
    }
    expect(() => checkAddress({ network: 'bitcoin', operator, address: alias })).toThrow()
    const full = 'bitcoin:bc1qexample?lightning=' + encodeURIComponent(alias) + '&ArK=' + recipient.address
    expect(receivingAddress(full)).toBe(recipient.address)
    const intent = new URL(
      links('https://wallet.example/', 'https://collect.example/#return=test', {
        address: alias,
        amount: 523,
      }).installed,
    )
    expect(intent.searchParams.get('request')).toBe(
      'bitcoin:?lightning=coffee%2Btips%40lnurl.mutinynet.arkade.sh&amount=0.00000523',
    )
  })

  it('rejects ambiguous or unsafe reusable destinations instead of falling back to another rail', () => {
    for (const input of [
      'alice@localhost',
      'alice@127.0.0.1',
      'alice@bad.example/path',
      'alice@pay.example:123',
      'alice%2fother@pay.example',
      'alice@pay..example',
      'alice@pay.example?amount=10',
      'foo@@pay.example',
      'bitcoin:?lightning=a@pay.example&Lightning=b@pay.example',
      'bitcoin:?lightning=a@pay.example&REQ-ID=1',
      'bitcoin:?lightning=a@pay.example&ASSETID=test',
      'bitcoin:?lightning=lnbc123',
      'bitcoin:?ark=bad&lightning=a@pay.example',
      'bitcoin:?ark=&lightning=a@pay.example',
      'bitcoin:?ark=' + recipient.address + '&ARK=' + recipient.address,
      'bitcoin:?ark=alice@pay.example',
    ])
      expect(() => checkAddress({ ...recipient, address: receivingAddress(input) }), input).toThrow()
  })

  it('pins web destinations to their operator and does not inherit them for a custom operator', () => {
    const both = configuration({ VITE_RELAYS: 'wss://relay.example' })
    expect(both.sites.map((s) => s.network)).toEqual(['mutinynet', 'bitcoin'])
    expect(configuration({ VITE_NETWORK: 'bitcoin' }).sites).toEqual([both.sites[1]])
    expect(
      configuration({ VITE_NETWORK: 'bitcoin', VITE_OPERATOR_URL: 'https://other.example' }).sites[0].appUrl,
    ).toBeUndefined()
    for (const url of [
      'http://wallet.example',
      'https://user@wallet.example',
      'https://wallet.example/?callback=other',
      'javascript:alert(1)',
    ]) {
      expect(() => configuration({ VITE_APP_LINK_URL: url })).toThrow()
    }
  })
  it('wraps the same installed-wallet intent for the web and preserves the exact amount and callback', () => {
    const wallet = 'https://wallet.example/home/'
    const callback = 'https://app.example/project/?network=bitcoin#return=' + pub(secret()).slice(0, 32)
    const connect = links(wallet, callback)
    expect(new URL(connect.installed).searchParams.has('callback')).toBe(false)
    expect(new URL(connect.installed).searchParams.get('callback_fragment')).toBe(callback)
    expect(new URL(connect.installed).host).toBe('connect')
    for (const [amount, decimal] of [
      [1, '0.00000001'],
      [50000000, '0.50000000'],
      [100000001, '1.00000001'],
    ] as const) {
      const { web, installed } = links(wallet, callback, { address: 'example', amount })
      expect(web.split('#')[0]).toBe(wallet)
      expect(decodeURIComponent(new URL(web).hash.slice(1))).toBe(installed)
      const uri = new URL(installed)
      expect(uri.host).toBe('send')
      expect(uri.protocol).toBe('web+arkade:')
      expect(uri.searchParams.has('callback')).toBe(false)
      expect(uri.searchParams.get('callback_fragment')).toBe(callback)
      expect(uri.searchParams.get('request')).toBe('bitcoin:?ark=example&amount=' + decimal)
    }
  })
})

function relay() {
  const hooks = new Set<(e: Event) => void>()
  const events: Event[] = []
  const bus: EventBus = {
    async publish(event) {
      events.push(event)
      for (const listener of hooks) queueMicrotask(() => listener(event))
    },
    subscribe(filter, receive) {
      const on = (e: Event) => {
        if (matchFilter(filter, e)) receive(e)
      }
      hooks.add(on)
      for (const e of events) if (e.kind < 20000) queueMicrotask(() => on(e))
      return () => {
        hooks.delete(on)
      }
    },
  }
  return { events, bus }
}
const operator = pub(secret())
const address = () => new ArkAddress(hex.decode(operator), hex.decode(pub(secret())), networks.regtest.hrp).encode()
const recipient = { network: 'regtest', operator, address: address() }
const draft: Draft = { mode: 'once', title: 'Lunch for two', total: 1200 }
const bill: Bill = { people: ['Me', 'Lou', 'Ava'], includeMe: true, unit: 'sats', items: [], extra: 0 }
function wallet(send: Wallet['pay'] = async () => secret()): Wallet {
  return {
    service: pub(secret()),
    info: { arkade: { network: 'regtest', operatorPubkey: operator, payoutAddress: address() } } as Info,
    pay: vi.fn(send),
  }
}
describe('split math', () => {
  it('nets different payers across subsets before rounding and validates each destination', async () => {
    const items = [
      { name: 'Train', price: 901, payer: 0, people: [0, 1, 2] },
      { name: 'Hotel', price: 1199, payer: 1, people: [1, 2] },
    ]
    const group = { ...draft, mode: 'group' as const, total: 2100, bill: { ...bill, includeMe: false, items } }
    expect(groupBalances(group).map((b) => b.net)).toEqual([601, 299, -900])
    expect(shares(group).map((p) => p.amount)).toEqual([601, 299])
    const a = address(),
      b = address()
    const create = (destinations: string[]) => prepare({ ...group, destinations }, { ...recipient, address: '' })
    const r = await create([a, b, ''])
    expect(destination(r.doc, 0)).toEqual(a)
    expect(destination(r.doc, 1)).toEqual(b)
    expect(() => destination(r.doc, 2)).toThrow()
    for (const invalid of [
      [a, a, ''],
      [a, '', ''],
      [a, b, a],
      [a, b],
      [a, new ArkAddress(hex.decode(pub(secret())), hex.decode(pub(secret())), networks.regtest.hrp).encode(), ''],
    ]) {
      await expect(create(invalid)).rejects.toThrow()
    }
    expect(() =>
      shares({ ...group, bill: { ...group.bill, items: items.map((item) => ({ ...item, payer: 3 })) } }),
    ).toThrow()
    expect(() => shares({ ...group, total: 2101 })).toThrow()
    expect(
      shares({ ...group, bill: { ...group.bill, items: items.map((item) => ({ ...item, people: [item.payer] })) } }),
    ).toEqual([])
  })
  it('conserves every sat with equal, weighted, and large uneven splits', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33])
    for (const n of [1, 11, 101, 2245376, 2_100_000_000_000_000]) {
      const out = allocate(n, [901054323452, 234522, 34, 11, 99100023452])
      expect(out.reduce((s, n) => s + n)).toBe(n)
    }
    const items = [
      { name: 'Cake', price: 800, people: [0, 1] },
      { name: 'Tea', price: 200, people: [2] },
    ]
    const b = { ...draft, mode: 'split' as const, bill: { ...bill, items, extra: 200 } }
    expect(shares(b).map((s) => s.amount)).toEqual([480, 480, 240])
    expect(shares({ ...b, total: 600, bill: { ...b.bill, unit: 'money' } }).map((s) => s.amount)).toEqual([
      240, 240, 120,
    ])
    expect(() => shares({ ...b, total: 600 })).toThrow()
    expect(() => shares({ ...b, bill: { ...b.bill, items: [{ ...items[0], people: [0, 0] }] } })).toThrow()
  })
  it('splits shared prices before rounding so the first person does not get every odd sat', () => {
    const items = Array.from({ length: 3 }, () => ({ name: 'Extra', price: 1, people: [0, 1, 2] }))
    const group = { ...draft, mode: 'split' as const, total: 3, bill: { ...bill, items } }
    expect(shares(group).map((p) => p.amount)).toEqual([1, 1, 1])
    expect(shares({ ...group, total: 900, bill: { ...group.bill, unit: 'money' } }).map((p) => p.amount)).toEqual([
      300, 300, 300,
    ])
  })
  it('parses item prices, leaving totals and tip out of the item list', () => {
    expect(readItems('Tea  2.45\nCoffee $3,30\nSubtotal 5.75\nTax 1.00\nTOTAL 6.75', true)).toEqual([
      { name: 'Tea', price: 245 },
      { name: 'Coffee', price: 330 },
    ])
    for (const value of ['1.0', '0x10', '1e2', '-1', '9007199254740991', '1,2']) expect(parseAmount(value)).toBeNaN()
    expect(parseAmount('1.05', true)).toBe(105)
    expect(parseAmount('1.5', true)).toBe(150)
  })
})
describe('encrypted Nostr links', () => {
  it('pins the signed invoice, hides the address and rejects modified links', async () => {
    const r = await prepare(draft, recipient)
    const { events, bus } = relay()
    await publish(bus, r)
    const stored = JSON.stringify(events)
    for (const text of [draft.title, r.view, r.doc.address, r.key, r.doc.access]) expect(stored).not.toContain(text)
    expect(decodeInvoice(r, r.event).doc).toEqual(r.doc)
    expect(() => decodeInvoice({ ...r, view: secret() }, r.event)).toThrow()
    expect(() => decodeInvoice(r, { ...r.event, content: r.event.content + 'a' })).toThrow()
    expect(() => decodeInvoice({ ...r, id: secret() }, r.event)).toThrow()
    let loaded = ''
    const stop = listen(
      bus,
      r,
      (invoice) => (loaded = invoice.doc.title),
      () => {},
    )
    await vi.waitFor(() => expect(loaded).toBe(draft.title))
    stop()
  })
  it('requires a grant, retains an uncertain reservation and uses the same ID on recovery', async () => {
    const r = await prepare(draft, recipient)
    const { events, bus } = relay()
    const stop = serve(
      bus,
      [r.id],
      () => {},
      async () => true,
    )
    let sent = false
    const payer = wallet(async () => {
      if (!sent) {
        sent = true
        throw Error('lost reply')
      }
      return secret()
    })
    await expect(pay(bus, payer, r, 0, 1200)).rejects.toThrow('unknown')
    expect((await current(r.id, 0))?.phase).toBe('pending')
    expect(status((await book(r.id))!).states).toEqual(['held'])
    await expect(pay(bus, wallet(), r, 0, 1200)).rejects.toThrow('original connection')
    await pay(bus, payer, r, 0, 1200)
    expect(vi.mocked(payer.pay).mock.calls[0][0]).toEqual(vi.mocked(payer.pay).mock.calls[1][0])
    await vi.waitFor(async () => expect(status((await book(r.id))!).states).toEqual(['paid']))
    await expect(pay(bus, payer, r, 0, 1200, true)).rejects.toThrow()
    expect(events.filter((e) => e.kind === kind.grant)).toHaveLength(1)
    stop()
  })
  it('releases a refusal and does not credit a reported payment without an operator match', async () => {
    const r = await prepare(draft, recipient)
    const { bus } = relay()
    const stop = serve(
      bus,
      [r.id],
      () => {},
      async () => false,
    )
    const reject = wallet(async () => {
      throw new ConnectError('USER_REJECTED', 'No')
    })
    expect((await pay(bus, reject, r, 0, 1200)).phase).toBe('declined')
    await vi.waitFor(async () => expect(status((await book(r.id))!).states).toEqual(['open']))
    await pay(bus, wallet(), r, 0, 1200)
    await vi.waitFor(async () => expect((await book(r.id))!.checking).toHaveLength(1))
    expect(status((await book(r.id))!).states).toEqual(['held'])
    stop()
  })
  it('reusable links work with the creator offline and require a new explicit payment', async () => {
    const r = await prepare({ ...draft, mode: 'repeat', total: 0 }, recipient)
    const { bus } = relay()
    const payer = wallet()
    await pay(bus, payer, r, 0, 500)
    await expect(pay(bus, payer, r, 0, 500)).rejects.toThrow()
    await pay(bus, payer, r, 0, 600, true)
    expect(vi.mocked(payer.pay).mock.calls[0][0].id).not.toBe(vi.mocked(payer.pay).mock.calls[1][0].id)
    const stop = serve(
      bus,
      [r.id],
      () => {},
      async () => true,
    )
    await vi.waitFor(async () => expect((await book(r.id))!.receipts).toHaveLength(2))
    stop()
  })
  it('credits a transaction only once across links in the same browser', async () => {
    const a = await prepare({ ...draft, mode: 'repeat' }, recipient)
    const b = await prepare({ ...draft, mode: 'repeat' }, recipient)
    const { bus } = relay()
    const txid = secret()
    const stop = serve(
      bus,
      [a.id, b.id],
      () => {},
      async () => true,
    )
    await pay(
      bus,
      wallet(async () => txid),
      a,
      0,
      1200,
    )
    await vi.waitFor(async () => expect((await book(a.id))!.receipts).toHaveLength(1))
    const verified = vi.fn(async () => true)
    stop()
    const close = serve(bus, [b.id], () => {}, verified)
    await pay(
      bus,
      wallet(async () => txid),
      b,
      0,
      1200,
    )
    await vi.waitFor(() => expect(verified).toHaveBeenCalledOnce())
    expect((await book(b.id))!.receipts).toEqual([])
    close()
  })
  it('a lost report can be sent again without asking the wallet twice', async () => {
    const r = await prepare({ ...draft, mode: 'repeat' }, recipient)
    const { bus } = relay()
    const payer = wallet()
    const paid = await pay(
      {
        ...bus,
        publish: async () => {
          throw Error('offline')
        },
      },
      payer,
      r,
      0,
      1200,
    )
    expect(paid.synced).toBe(false)
    await sync(bus, paid)
    expect((await current(r.id, 0))?.synced).toBe(true)
    expect(payer.pay).toHaveBeenCalledTimes(1)
  })
})
