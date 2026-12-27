import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import { generateSecretKey, getPublicKey, verifyEvent, type Event } from 'nostr-tools/pure'
import { matchFilter, type Filter } from 'nostr-tools/filter'
import {
  approvePairing,
  parsePairing,
  relayBus,
  servePairing,
  type WalletOptions,
  type Payment,
} from '@arkade-os/connect'
import { ArkAddress, networks } from '@arkade-os/sdk'
import { hex } from '@scure/base'
import type { Page } from '@playwright/test'
import { expect } from '@playwright/test'
import { build } from 'vite'
import jsQR from 'jsqr'

export async function assertQR(page: Page, expected: string) {
  await expect(page.getByLabel('QR code', { exact: true })).toHaveAttribute('width', /^(392|528)$/)
  const image = await page.getByLabel('QR code', { exact: true }).evaluate((node: HTMLCanvasElement) => {
    const { width, height } = node.getBoundingClientRect()
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(width * 2)
    canvas.height = Math.round(height * 2)
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(node, 0, 0, canvas.width, canvas.height)
    const bits = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let data = ''
    for (let i = 0; i < bits.length; i += 16000) data += String.fromCharCode(...bits.subarray(i, i + 16000))
    return { encoded: btoa(data), width: canvas.width, height: canvas.height }
  })
  expect(image.width).toBe(image.height)
  const code = jsQR(new Uint8ClampedArray(Buffer.from(image.encoded, 'base64')), image.width, image.height)
  expect(code?.data === expected).toBe(true)
}

const key = () => getPublicKey(generateSecretKey())
const operator = key()
const client = () => new ArkAddress(hex.decode(operator), hex.decode(key()), networks.regtest.hrp).encode()
const path = '/team/collect/'
const types: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.gz': 'application/gzip',
  '.svg': 'image/svg+xml',
}

export async function setup(dual = false) {
  let delayed = false
  const ledger = new Map<string, { payment: Payment; createdAt: string }>()
  const sessions: (() => void)[] = []
  const pageRequests: string[] = []
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, 'http://localhost')
    if (url.pathname === path) pageRequests.push(req.url!)
    if (url.pathname === '/v1/info') {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({ network: 'regtest', signerPubkey: '02' + operator, vtxoMinAmount: '1', vtxoMaxAmount: '-1' }),
      )
      return
    }
    if (url.pathname.endsWith('/vtxos')) {
      const vtxos = delayed
        ? []
        : url.searchParams.getAll('outpoints').flatMap((p) => {
            const [txid, vout] = p.split(':')
            const result = ledger.get(txid)
            if (!result || vout !== '0') return []
            const { payment, createdAt } = result
            return [
              {
                outpoint: { txid, vout: 0 },
                createdAt,
                amount: String(payment.amount),
                script: hex.encode(ArkAddress.decode(payment.address).pkScript),
                isPreconfirmed: true,
                isSpent: false,
                isSwept: false,
                isUnrolled: false,
                commitmentTxids: [],
                expiresAt: null,
              },
            ]
          })
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ vtxos }))
      return
    }
    const name = url.pathname.slice(path.length) || 'index.html'
    try {
      if (!url.pathname.startsWith(path) || !/^[a-zA-Z0-9_./-]+$/.test(name) || name.includes('..')) throw Error()
      const data = await readFile('dist-test/' + name)
      res.setHeader('content-type', types[extname(name)] ?? 'application/octet-stream')
      res.end(data)
    } catch {
      res.writeHead(404)
      res.end()
    }
  })
  const relay = new WebSocketServer({ server })
  const records = new Map<string, Event>()
  const listeners = new Set<(e: Event) => void>()
  relay.on('connection', (socket) => {
    const filters = new Map<string, Filter>()
    function emit(e: Event) {
      for (const [id, f] of filters) if (matchFilter(f, e)) socket.send(JSON.stringify(['EVENT', id, e]))
    }
    listeners.add(emit)
    socket.on('close', () => listeners.delete(emit))
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString())
      if (msg[0] === 'REQ') {
        filters.set(msg[1], msg[2])
        for (const event of records.values())
          if (matchFilter(msg[2], event)) socket.send(JSON.stringify(['EVENT', msg[1], event]))
        socket.send(JSON.stringify(['EOSE', msg[1]]))
      } else if (msg[0] === 'CLOSE') filters.delete(msg[1])
      else if (msg[0] === 'EVENT') {
        const e: Event = msg[1]
        if (!verifyEvent(e)) return
        if (e.kind < 20000 || e.kind >= 30000) records.set(e.id, e)
        socket.send(JSON.stringify(['OK', e.id, true, '']))
        for (const listen of listeners) listen(e)
      }
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Missing local port')
  const origin = 'http://127.0.0.1:' + address.port
  const ws = origin.replace('http:', 'ws:')
  Object.assign(process.env, {
    VITE_OPERATOR_URL: dual ? '' : origin,
    VITE_RELAYS: ws,
    VITE_NETWORK: dual ? '' : 'regtest',
    VITE_WALLET_URL: '',
    VITE_APP_LINK_URL: '',
  })
  await build({ build: { outDir: 'dist-test' }, logLevel: 'error' })
  async function pair(page: Page, receive: boolean, approvePayment: () => boolean = () => true) {
    await page.getByRole('button', { name: receive ? 'Connect wallet' : 'Connect to pay', exact: true }).click()
    await page.getByRole('button', { name: 'Copy pairing link' }).click()
    const link = await page.evaluate(() => sessionStorage.getItem('test clipboard')!)
    await assertQR(page, link)
    const parsed = parsePairing(link)
    expect(parsed.request_methods).toEqual(receive ? ['get_info'] : ['get_info', 'ark_pay'])
    const bus = relayBus([ws])
    const walletKey = key()
    const payoutAddress = client()
    const journal = new Map<string, string>()
    const options: WalletOptions = {
      alias: 'Test wallet',
      network: 'regtest',
      operatorPubkey: operator,
      payoutAddress,
      signer: { xOnlyPublicKey: async () => hex.decode(walletKey) },
      prefixes: new Map(),
      approve: async (req) => req.method === 'connect' || approvePayment(),
      async pay(payment) {
        if (journal.has(payment.id)) return journal.get(payment.id)!
        const txid = key()
        ledger.set(txid, { payment, createdAt: String(Math.floor(Date.now() / 1000)) })
        journal.set(payment.id, txid)
        return txid
      },
    }
    const binding = await approvePairing(link, options)
    const host = await servePairing(bus, generateSecretKey(), binding, options, { announce: true })
    sessions.push(() => {
      host.close()
      bus.close()
    })
    await expect(page.getByRole('dialog').locator('code')).toHaveText(payoutAddress)
    await page.getByRole('button', { name: 'Addresses match' }).click()
    await expect(page.getByRole('dialog')).toHaveCount(0)
    return payoutAddress
  }
  return {
    url: origin + path,
    pageRequests,
    client,
    operator,
    pair,
    ledger,
    records,
    delayIndex(value: boolean) {
      delayed = value
    },
    close() {
      for (const close of sessions) close()
      for (const c of relay.clients) c.terminate()
      relay.close()
      server.closeAllConnections()
      server.close()
    },
  }
}
