import 'fake-indexeddb/auto'
import type { EventBus } from '@arkade-os/connect'
import { ArkAddress, networks } from '@arkade-os/sdk'
import { hex } from '@scure/base'
import type { Event } from 'nostr-tools/pure'
import { describe, expect, it, vi } from 'vitest'
import { decideLightning, prepare, serve, verifyReceipt } from '../src/host'
import { book, status } from '../src/store'
import { kind, pub, read, seal, secret } from '../src/wire'

async function setup(mode: 'repeat' | 'once', lightning = true) {
  const operator = pub(secret())
  const address = lightning
    ? 'shop@example.org'
    : new ArkAddress(hex.decode(operator), hex.decode(pub(secret())), networks.bitcoin.hrp).encode()
  const b = await prepare({ title: 'Coffee', mode, total: 500 }, { address, network: 'bitcoin', operator })
  let receive: (event: Event) => void
  const replies: Event[] = []
  const bus: EventBus = {
    async publish(event) {
      replies.push(event)
    },
    subscribe(_, handler) {
      receive = handler
      return () => {}
    },
  }
  const verify = vi.fn(async () => true)
  const onError = vi.fn()
  const stop = serve(bus, [b.id], onError, verify)
  const send = (key: string, fields: object, type: number = kind.report) =>
    receive(seal(type, key, b.owner, { access: b.doc.access, slot: 0, amount: 500, ...fields }, b.id))
  const latest = async () => (await book(b.id))!
  const waitFor = async (count: number) => {
    await vi.waitFor(async () => expect((await latest()).checking).toHaveLength(count))
    return latest()
  }
  return { b, bus, verify, replies, send, waitFor, latest, stop, onError }
}

describe('Lightning receipts', () => {
  it('only accepts an output match for a direct Arkade address', async () => {
    const { bus, b, send, verify, latest, stop } = await setup('repeat', false)
    const key = secret()
    send(key, { manual: true })
    const txid = secret()
    send(secret(), { txid })
    await vi.waitFor(async () => expect((await latest()).receipts).toHaveLength(1))
    expect(await decideLightning(bus, b.id, pub(key), true)).toBe(false)
    expect((await latest()).checking).toEqual([])
    expect((await latest()).receipts[0].txid).toBe(txid)
    expect(verify).toHaveBeenCalledOnce()
    stop()
  })

  it('only credits the reserved payer after the creator confirms, once across tabs', async () => {
    const { b, bus, verify, replies, send, waitFor, latest, stop, onError } = await setup('once')
    const key = secret()
    send(key, {}, kind.claim)
    await vi.waitFor(async () => expect((await latest()).held[0]?.who).toBe(pub(key)))
    send(secret(), { manual: true })
    send(key, { txid: secret() })
    send(key, { manual: true, txid: secret() })
    send(key, { manual: true })
    const queued = await waitFor(1)
    expect(queued.checking[0]).toMatchObject({ who: pub(key), amount: 500, manual: true })
    await verifyReceipt(bus, queued, queued.checking[0], verify)
    expect(verify).not.toHaveBeenCalled()
    expect(status(await latest()).states).toEqual(['held'])
    const decide = () => decideLightning(bus, b.id, pub(key), true)
    const results = await Promise.all([decide(), decide()])
    expect(results.filter(Boolean)).toHaveLength(1)
    const confirmed = await latest()
    expect(confirmed.checking).toEqual([])
    expect(confirmed.receipts).toEqual(queued.checking)
    expect(read(replies.at(-1)!, kind.status, b.view, b.id, b.owner)).toMatchObject({ count: 1, states: ['paid'] })
    expect(onError).not.toHaveBeenCalled()
    stop()
  })

  it('reopens a dismissed share without letting the old report or reservation return', async () => {
    const { b, bus, send, waitFor, latest, stop } = await setup('once')
    const key = secret()
    send(key, {}, kind.claim)
    await vi.waitFor(async () => expect((await latest()).held[0]?.who).toBe(pub(key)))
    send(key, { manual: true })
    await waitFor(1)
    await decideLightning(bus, b.id, pub(key), false)
    expect(status(await latest()).states).toEqual(['open'])
    expect(await decideLightning(bus, b.id, pub(key), true)).toBe(false)
    send(key, {}, kind.claim)
    send(key, { manual: true })
    const next = secret()
    send(next, {}, kind.claim)
    await vi.waitFor(async () => expect((await latest()).held[0]?.who).toBe(pub(next)))
    expect((await latest()).checking).toEqual([])
    stop()
  })

  it('distinguishes equally sized reusable payments and ignores already handled reports', async () => {
    const { b, bus, send, waitFor, latest, stop } = await setup('repeat')
    const [first, second, third] = [secret(), secret(), secret()]
    for (const key of [first, first, second]) send(key, { manual: true })
    await waitFor(2)
    await decideLightning(bus, b.id, pub(first), false)
    await decideLightning(bus, b.id, pub(second), true)
    for (const key of [first, second, third]) send(key, { manual: true })
    const queued = await waitFor(1)
    expect(queued.checking[0].who).toBe(pub(third))
    await decideLightning(bus, b.id, pub(third), true)
    expect((await latest()).receipts.map((r) => r.who)).toEqual([pub(second), pub(third)])
    stop()
  })
})
