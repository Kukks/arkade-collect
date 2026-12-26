import { generateSecretKey, getPublicKey, finalizeEvent, verifyEvent, type Event } from 'nostr-tools/pure'
import { v2 as nip44 } from 'nostr-tools/nip44'
import { hex } from '@scure/base'
import type { EventBus } from '@arkade-os/connect'
import { checkInvoice, isKey, requireValue, type Invoice } from './model'
import { appPage } from './settings'

export const kind = { invoice: 7851, status: 7852, report: 7853, claim: 27851, grant: 27852 } as const
export const secret = () => hex.encode(generateSecretKey())
export const pub = (key: string) => getPublicKey(hex.decode(key))
export const now = () => Math.floor(Date.now() / 1000)
export type Link = { id: string; view: string }
export type Request = Link & { owner: string; doc: Invoice; created: number }
export type Status = { revision: number; states: ('open' | 'held' | 'paid')[]; count: number }
export function parseLink(text: string): Link {
  const parts = text.split('.')
  requireValue(parts.length === 2 && isKey(parts[0]) && isKey(parts[1]), 'This link is incomplete.')
  pub(parts[1])
  return { id: parts[0], view: parts[1] }
}
export function shareUrl(r: Request) {
  return appPage('pay/' + r.id + '.' + r.view, r.doc.network)
}

export function seal(type: number, key: string, to: string, data: object, ref?: string) {
  const bytes = hex.decode(key)
  const tags = ref ? [['e', ref]] : []
  const content = nip44.encrypt(JSON.stringify(data), nip44.utils.getConversationKey(bytes, to))
  return finalizeEvent({ kind: type, content, created_at: now(), tags }, bytes)
}

export function read(event: Event, type: number, key: string, ref?: string, author?: string): unknown {
  requireValue(
    event?.kind === type &&
      (!author || event.pubkey === author) &&
      isKey(event.pubkey) &&
      Number.isSafeInteger(event.created_at) &&
      event.created_at <= now() + 120 &&
      typeof event.content === 'string' &&
      event.content.length <= 50000 &&
      Array.isArray(event.tags) &&
      event.tags.length === (ref ? 1 : 0) &&
      (!ref || (event.tags[0][0] === 'e' && event.tags[0][1] === ref)) &&
      verifyEvent(structuredClone(event)),
    'Invalid relay event.',
  )
  return JSON.parse(nip44.decrypt(event.content, nip44.utils.getConversationKey(hex.decode(key), event.pubkey)))
}

export function decodeInvoice(link: Link, event: Event): Request {
  requireValue(link.id === event.id, 'Wrong link.')
  const doc = checkInvoice(read(event, kind.invoice, link.view))
  return { ...link, doc, owner: event.pubkey, created: event.created_at }
}

export function listen(bus: EventBus, link: Link, ready: (r: Request) => void, changed: (s: Status) => void) {
  let stopStatus: (() => void) | undefined
  let revision = -1
  const stop = bus.subscribe({ ids: [link.id], kinds: [kind.invoice] }, (event) => {
    if (stopStatus) return
    try {
      const r = decodeInvoice(link, event)
      ready(r)
      stopStatus = bus.subscribe({ authors: [r.owner], kinds: [kind.status], '#e': [link.id] }, (item) => {
        try {
          const state = read(item, kind.status, link.view, link.id, r.owner) as Status
          if (
            !Number.isSafeInteger(state.revision) ||
            state.revision <= revision ||
            !Array.isArray(state.states) ||
            state.states.length !== (r.doc.bill?.people.length ?? 1) ||
            !state.states.every((s) => ['held', 'paid', 'open'].includes(s)) ||
            !Number.isSafeInteger(state.count) ||
            state.count < 0
          )
            return
          revision = state.revision
          changed(state)
        } catch {
          /* Relays can send unrelated events. */
        }
      })
    } catch {
      /* Wait for another relay. */
    }
  })
  return () => {
    stop()
    stopStatus?.()
  }
}
