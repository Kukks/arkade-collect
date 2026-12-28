import { test, expect, type Page } from '@playwright/test'
import { generateSecretKey, getPublicKey } from 'nostr-tools/pure'
import { ArkAddress, networks } from '@arkade-os/sdk'
import { hex } from '@scure/base'
import { setup } from './fixture'

let site: Awaited<ReturnType<typeof setup>>
test.beforeAll(async () => {
  site = await setup(true)
})
test.afterAll(() => site?.close())
const key = () => getPublicKey(generateSecretKey())

// Use only the local test relay and ledger, even when exercising the production network selector.
async function wallet(page: Page) {
  const signer = key()
  const address = new ArkAddress(hex.decode(site.operator), hex.decode(signer), networks.bitcoin.hrp).encode()
  await page.route(/^https:\/\/(arkade\.money|arkade-wallet\.pages\.dev)\//, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<p>Test wallet</p>' }),
  )
  await page.route(/^https:\/\/(arkade\.computer|mutinynet\.arkade\.sh)\//, async (route) => {
    const url = new URL(route.request().url())
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ headers })
    if (url.pathname === '/v1/info')
      return route.fulfill({
        headers,
        json: {
          network: url.hostname === 'arkade.computer' ? 'bitcoin' : 'mutinynet',
          signerPubkey: '02' + site.operator,
          vtxoMinAmount: '330',
          vtxoMaxAmount: '50000000',
        },
      })
    if (!url.pathname.endsWith('/vtxos')) return route.abort()
    const reply = await page.request.get(new URL(site.url).origin + url.pathname + url.search)
    await route.fulfill({ headers, json: await reply.json() })
  })
  return { address, pubkey: signer }
}
async function intent(page: Page, action: string, mainnet = true) {
  await page.waitForURL((u) => u.host === (mainnet ? 'arkade.money' : 'arkade-wallet.pages.dev'))
  const url = new URL(page.url())
  expect(url.search).toBe('')
  const uri = new URL(decodeURIComponent(url.hash.slice(1)))
  expect(uri.protocol).toBe('web+arkade:')
  expect(uri.host).toBe(action)
  expect(uri.searchParams.has('callback')).toBe(false)
  const callback = new URL(uri.searchParams.get('callback_fragment')!)
  expect(callback.origin + callback.pathname).toBe(site.url)
  expect(callback.search).toBe(mainnet ? '?network=bitcoin' : '')
  expect(/^#return=[0-9a-f]{32}$/.test(callback.hash)).toBe(true)
  return { callback, request: uri.searchParams.get('request') }
}
async function start(page: Page) {
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await page.getByText('Use a private wallet redirect').click()
  await page.getByRole('button', { name: 'Open Arkade Wallet' }).click()
}
async function respond(page: Page, url: URL, fields: Record<string, string>) {
  const result = new URL(url)
  const fragment = new URLSearchParams(result.hash.slice(1))
  for (const [k, v] of Object.entries(fields)) fragment.set(k, v)
  result.hash = fragment.toString()
  const before = site.pageRequests.length
  await page.goto(result.href)
  if (site.pageRequests.length > before) expect(site.pageRequests.at(-1) === url.pathname + url.search).toBe(true)
}

test('mainnet preserves drafts, enforces limits and verifies a redirected payment before reporting it', async ({
  browser,
  page,
}) => {
  const recipient = await wallet(page)
  await page.goto(site.url)
  await expect(page.getByText('Mutinynet · Test sats')).toBeVisible()
  await page.getByRole('link', { name: 'Switch to Bitcoin mainnet' }).click()
  await expect(page.getByText('Bitcoin mainnet · Real bitcoin')).toBeVisible()
  const title = page.getByPlaceholder('e.g. Coffee beans')
  const amount = page.getByLabel('Amount', { exact: true })
  await title.fill('Morning coffee')
  await amount.fill('300')
  await start(page)
  const connect = await intent(page, 'connect')
  expect(connect.request).toBeNull()
  const requests = site.pageRequests.length
  await respond(page, connect.callback, recipient)
  expect(site.pageRequests.slice(requests)).toEqual(['/team/collect/?network=bitcoin'])
  await expect(page.getByRole('dialog').locator('code')).toHaveText(recipient.address)
  await page.getByRole('button', { name: 'Addresses match' }).click()
  expect(page.url()).toBe(site.url + '?network=bitcoin#links')
  await expect(title).toHaveValue('Morning coffee')
  await expect(amount).toHaveValue('300')
  const create = page.getByRole('button', { name: 'Create payment link' })
  await create.click()
  await expect(page.getByRole('alert')).toContainText('at least 330 sats')
  await amount.fill('50000001')
  await create.click()
  await expect(page.getByRole('alert')).toContainText('up to 50,000,000 sats')
  await amount.fill('600')
  await create.click()
  const link = await page.getByLabel('Share link').inputValue()
  expect(link.startsWith(site.url + '?network=bitcoin#pay/')).toBe(true)
  const guest = await browser.newPage({ viewport: { width: 360, height: 800 } })
  await wallet(guest)
  await guest.goto(link.replace('?network=bitcoin', ''))
  await expect(guest.getByRole('alert')).toContainText('different network')
  const pay = guest.getByRole('button', { name: 'Pay 600 sats in Arkade' })
  await expect(pay).toHaveCount(0)
  await guest.getByRole('link', { name: 'Switch to Bitcoin mainnet' }).click()
  await expect(pay).toBeVisible()
  expect(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await pay.click()
  const send = await intent(guest, 'send')
  const request = new URL(send.request!)
  expect(request.protocol).toBe('bitcoin:')
  expect(request.searchParams.get('amount')).toBe('0.00000600')
  expect(request.searchParams.get('ark')).toBe(recipient.address)
  const txid = key()
  const payments = site.pageRequests.length
  await respond(guest, send.callback, { status: 'sent', txid })
  expect(site.pageRequests.slice(payments)).toEqual(['/team/collect/?network=bitcoin'])
  await expect(guest.getByText(/No matching payment yet/)).toBeVisible()
  expect(guest.url() === link).toBe(true)
  await expect(pay).toHaveCount(0)
  await expect(guest.getByLabel('Transaction ID')).toHaveValue(txid)
  const payment = { address: recipient.address, amount: 600, id: key(), label: 'Coffee' }
  const createdAt = String(Math.floor(Date.now() / 1000))
  site.ledger.set(txid, { payment: { ...payment, amount: 601 }, createdAt })
  await guest.getByRole('button', { name: 'Check payment' }).click()
  await expect(guest.getByRole('alert').last()).toContainText('No matching payment')
  site.ledger.set(txid, { payment, createdAt })
  await guest.getByRole('button', { name: 'Check payment' }).click()
  await expect(guest.getByText('Payment sent')).toBeVisible()
  await expect(guest.getByRole('alert')).toHaveCount(0)
  await expect(page.getByText('600 sats received · 1 payment')).toBeVisible()
  await respond(guest, send.callback, { status: 'sent', txid })
  await expect(guest.getByRole('alert')).toContainText('already been used')
  await guest.context().close()
})

for (const repeat of [false, true]) {
  test(`Lightning ${repeat ? 'unified reusable link' : 'address'} needs the recipient to confirm receipt`, async ({
    page,
    browser,
  }) => {
    const alias = repeat ? 'coffee+tips@example.org' : 'test-shop@lnurl.mutinynet.arkade.sh'
    const base = site.url + (repeat ? '?network=bitcoin' : '')
    const start = site.pageRequests.length
    await page.setViewportSize({ width: 390, height: 844 })
    await wallet(page)
    await page.goto(base + '#links')
    await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
    await page.getByLabel('Receiving address').fill(repeat ? 'bitcoin:?lightning=' + encodeURIComponent(alias) : alias)
    if (!repeat) await page.screenshot({ path: 'test-results/lightning-address.png' })
    await page.getByRole('button', { name: 'Check address' }).click()
    await expect(page.getByRole('dialog').locator('code')).toHaveText(alias)
    await page.getByRole('button', { name: 'Addresses match' }).click()
    if (repeat) await page.getByRole('button', { name: 'Reusable' }).click()
    await page.getByPlaceholder('e.g. Coffee beans').fill('Tea')
    await page.getByLabel('Amount', { exact: true }).fill('640')
    await page.getByRole('button', { name: 'Create payment link' }).click()
    const link = await page.getByLabel('Share link').inputValue()
    const guest = await browser.newPage({ viewport: { width: 360, height: 800 } })
    await wallet(guest)
    await guest.goto(link)
    await expect(guest.getByText(alias, { exact: true })).toBeVisible()
    await expect(guest.getByRole('button', { name: 'Connect to pay' })).toHaveCount(0)
    const pay = guest.getByRole('button', { name: 'Pay 640 sats in Arkade' })
    await pay.click()
    const send = await intent(guest, 'send', repeat)
    expect(send.request).toBe('bitcoin:?lightning=' + encodeURIComponent(alias) + '&amount=0.00000640')
    if (repeat) {
      await guest.goBack()
      await expect(pay).toHaveCount(0)
      await guest.getByRole('button', { name: 'I paid in my wallet' }).click()
    } else {
      await respond(guest, send.callback, { status: 'sent', txid: key() })
    }
    await expect(guest.getByText('Payment reported')).toBeVisible()
    const review = page.getByRole('button', { name: 'Review payment' })
    await expect(review).toBeVisible()
    await page.reload()
    await review.click()
    await expect(page.getByText('0 sats received · 0 payments')).toBeAttached()
    await expect(page.getByRole('dialog').locator('code')).toHaveText(alias)
    await expect(page.getByRole('dialog')).toContainText('640 sats')
    if (!repeat) await page.screenshot({ path: 'test-results/lightning-review.png' })
    await page.getByRole('button', { name: 'Confirm received' }).click()
    await expect(page.getByText('640 sats received · 1 payment')).toBeVisible()
    await expect(page.getByText(/Confirmed manually/)).toBeVisible()
    await expect(review).toHaveCount(0)
    if (repeat) {
      await guest.getByRole('button', { name: 'Pay again' }).click()
      await pay.click()
      const next = await intent(guest, 'send')
      await respond(guest, next.callback, { status: 'sent' })
      await review.click()
      await page.getByRole('button', { name: 'Dismiss report' }).click()
      await expect(review).toHaveCount(0)
      await expect(page.getByText('640 sats received · 1 payment')).toBeVisible()
    } else {
      await expect(guest.getByText('Marked received')).toBeVisible()
      await expect(pay).toHaveCount(0)
    }
    expect(site.pageRequests.slice(start).every((path) => path === new URL(base).pathname + new URL(base).search)).toBe(
      true,
    )
    await guest.context().close()
  })
}

test('a mixed group keeps each payment route and confirmation tied to its own share', async ({ page, browser }) => {
  const { address } = await wallet(page)
  await page.goto(site.url + '?network=bitcoin#split')
  await page.getByRole('button', { name: 'Group', exact: true }).click()
  await page.getByLabel('Group name').fill('Weekend')
  await page.getByLabel('Expense 1').fill('Lunch')
  await page.getByLabel('Price 1').fill('4200')
  await page.getByLabel('Paid by 1').selectOption({ label: 'Alex' })
  await page.getByRole('button', { name: 'Add expense' }).click()
  await page.getByLabel('Expense 2').fill('Brunch')
  await page.getByLabel('Price 2').fill('3000')
  await page.getByLabel('Paid by 2').selectOption({ label: 'Sam' })
  await page.getByLabel('Alex’s receiving address').fill('bitcoin:?ark=' + address + '&lightning=other@example.org')
  await page.getByLabel('Sam’s receiving address').fill('bitcoin:?lightning=sam%40pay.example')
  await page.getByRole('button', { name: 'Create settlement' }).click()
  const guest = await browser.newPage()
  await wallet(guest)
  await guest.goto(await page.getByLabel('Share link').inputValue())
  await guest.getByRole('button', { name: /Jo → Sam/ }).click()
  await guest.getByRole('button', { name: 'Pay 600 sats in Arkade' }).click()
  const payment = await intent(guest, 'send')
  expect(payment.request).toBe('bitcoin:?lightning=sam%40pay.example&amount=0.00000600')
  await respond(guest, payment.callback, { status: 'sent' })
  await page.getByRole('button', { name: 'Review payment' }).click()
  await expect(page.getByRole('dialog')).toContainText('Ask Sam to check their wallet')
  await page.getByRole('button', { name: 'Confirm received' }).click()
  await expect(page.getByText('600 sats settled · 1 payment')).toBeVisible()
  await guest.getByRole('button', { name: /Jo → Alex/ }).click()
  await guest.getByRole('button', { name: 'Pay 1,800 sats in Arkade' }).click()
  const direct = await intent(guest, 'send')
  expect(direct.request).toBe('bitcoin:?ark=' + address + '&amount=0.00001800')
  await respond(guest, direct.callback, { error: 'denied' })
  await expect(guest.getByRole('alert')).toContainText('declined')
  await expect(page.getByText('600 sats settled · 1 payment')).toBeVisible()
  await guest.context().close()
})

test('callbacks are network-bound, single use and require explicit address confirmation', async ({ page }) => {
  const recipient = await wallet(page)
  await page.goto(site.url + '?network=unknown')
  await expect(page.getByRole('alert')).toContainText('Unsupported network')
  await page.goto(site.url + '?network=bitcoin&network=mutinynet')
  await expect(page.getByRole('alert')).toContainText('Unsupported network')
  await page.goto(site.url + '#split')
  await start(page)
  const { callback } = await intent(page, 'connect', false)
  const other = new URL(callback)
  other.searchParams.set('network', 'bitcoin')
  await respond(page, other, recipient)
  await expect(page.getByRole('alert')).toContainText('expired')
  await respond(page, callback, recipient)
  await expect(page.getByRole('alert')).toContainText('does not match')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await start(page)
  const alias = await intent(page, 'connect', false)
  await respond(page, alias.callback, { ...recipient, address: 'alias@pay.example' })
  await expect(page.getByRole('alert')).toContainText('invalid address')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await start(page)
  const retry = await intent(page, 'connect', false)
  await respond(page, retry.callback, { error: 'denied' })
  await expect(page.getByRole('alert')).toContainText('cancelled')
  expect(page.url()).toBe(site.url + '#split')
})

test('a denied payment can be retried, a missing ID cannot initiate a second payment', async ({ browser, page }) => {
  const recipient = await wallet(page)
  await page.goto(site.url + '?network=bitcoin#links')
  await start(page)
  await respond(page, (await intent(page, 'connect')).callback, recipient)
  await page.getByRole('button', { name: 'Addresses match' }).click()
  await page.getByRole('button', { name: 'Reusable' }).click()
  await page.getByPlaceholder('e.g. Coffee beans').fill('Tea')
  await page.getByLabel('Amount', { exact: true }).fill('1000')
  await page.getByRole('button', { name: 'Create payment link' }).click()
  const guest = await browser.newPage()
  await wallet(guest)
  const url = await page.getByLabel('Share link').inputValue()
  await guest.goto(url)
  const pay = guest.getByRole('button', { name: 'Pay 1,000 sats in Arkade' })
  await pay.click()
  await respond(guest, (await intent(guest, 'send')).callback, { error: 'denied' })
  await expect(guest.getByRole('alert')).toContainText('declined')
  await pay.click()
  await respond(guest, (await intent(guest, 'send')).callback, { status: 'sent' })
  await expect(guest.getByRole('alert')).toContainText('No transaction ID')
  await guest.reload()
  await expect(guest.getByRole('button', { name: 'Check payment' })).toBeVisible()
  await expect(pay).toHaveCount(0)
  const txid = key()
  const payment = { address: recipient.address, amount: 1000, id: key(), label: 'Tea' }
  site.ledger.set(txid, { payment, createdAt: String(Math.floor(Date.now() / 1000)) })
  await guest.getByLabel('Transaction ID').fill(txid)
  await guest.getByRole('button', { name: 'Check payment' }).click()
  await guest.getByRole('button', { name: 'Pay again' }).click()
  await pay.click()
  // Even a plausible timestamp cannot make a previous payment count twice.
  site.ledger.set(txid, { payment, createdAt: String(Math.floor(Date.now() / 1000)) })
  await respond(guest, (await intent(guest, 'send')).callback, { status: 'sent', txid })
  await expect(guest.getByRole('alert')).toContainText('already used')
  await expect(pay).toHaveCount(0)
  await guest.context().close()
})

test('older wallets can share an address manually and finish a payment without a callback', async ({
  browser,
  page,
}) => {
  const { address } = await wallet(page)
  const requests = site.pageRequests.length
  await page.goto(site.url + '?network=bitcoin#links')
  await page.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await expect(page.getByRole('link', { name: 'arkade.money' })).toHaveAttribute('href', 'https://arkade.money/')
  const input = page.getByLabel('Receiving address')
  await input.fill(new ArkAddress(hex.decode(site.operator), hex.decode(key()), networks.mutinynet.hrp).encode())
  await page.getByRole('button', { name: 'Check address' }).click()
  await expect(page.getByRole('alert')).toContainText('Could not verify')
  await input.fill('bitcoin:?ark=' + address + '&ark=' + address)
  await page.getByRole('button', { name: 'Check address' }).click()
  await expect(page.getByRole('alert')).toContainText('Could not verify')
  await input.fill(address)
  await page.getByRole('button', { name: 'Check address' }).click()
  await expect(page.getByRole('dialog').locator('code')).toHaveText(address)
  await page.getByRole('button', { name: 'Addresses match' }).click()
  await page.getByPlaceholder('e.g. Coffee beans').fill('Ticket')
  await page.getByLabel('Amount', { exact: true }).fill('700')
  await page.getByRole('button', { name: 'Create payment link' }).click()
  const guest = await browser.newPage()
  await wallet(guest)
  const link = await page.getByLabel('Share link').inputValue()
  await guest.goto(link)
  const pay = guest.getByRole('button', { name: 'Pay 700 sats in Arkade' })
  await pay.click()
  await intent(guest, 'send')
  await guest.goBack()
  await expect(guest.getByRole('button', { name: 'Check payment' })).toBeVisible()
  await expect(pay).toHaveCount(0)
  const txid = key()
  const payment = { address, amount: 700, id: key(), label: 'Ticket' }
  site.ledger.set(txid, { payment, createdAt: String(Math.floor(Date.now() / 1000)) })
  await guest.getByLabel('Transaction ID').fill(txid)
  await guest.getByRole('button', { name: 'Check payment' }).click()
  await expect(guest.getByText('Payment sent')).toBeVisible()
  await expect(page.getByText('700 sats received · 1 payment')).toBeVisible()
  expect(site.pageRequests.slice(requests).every((path) => path === '/team/collect/?network=bitcoin')).toBe(true)
  await guest.context().close()
})

test('rejects mixed query results and duplicate state without consuming a valid private return', async ({ page }) => {
  const recipient = await wallet(page)
  await page.goto(site.url + '?network=bitcoin#links')
  await start(page)
  const { callback } = await intent(page, 'connect')
  const mixed = new URL(callback)
  mixed.searchParams.set('error', 'denied')
  await respond(page, mixed, recipient)
  await expect(page.getByRole('alert')).toContainText('Invalid wallet return')
  expect(page.url()).toBe(site.url + '?network=bitcoin#links')
  const duplicate = new URL(callback)
  duplicate.hash += '&return=other'
  await respond(page, duplicate, recipient)
  await expect(page.getByRole('alert')).toContainText('Invalid wallet return')
  await respond(page, callback, recipient)
  await expect(page.getByRole('dialog').locator('code')).toHaveText(recipient.address)
  expect(page.url()).toBe(site.url + '?network=bitcoin#links')
})
