import { expect, test, type Browser, type Page } from '@playwright/test'
import { ArkAddress, RestIndexerProvider, RestOperatorProvider } from '@arkade-os/sdk'
import { hex } from '@scure/base'

const operator = 'http://localhost:7070'
const home = 'http://127.0.0.1:4206/'
const walletUrl = 'http://127.0.0.1:3002/'

async function fund(address: string) {
  const funding = await fetch('http://localhost:7011/api/v1/send/offchain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address, amount: 5000 }),
  })
  expect(funding.ok).toBe(true)
}

async function approveInWallet(app: Page) {
  await app.getByRole('button', { name: 'Pay 600 sats in Arkade' }).click()
  await app.getByText('Continue', { exact: true }).click()
  await expect(app.getByTestId('primary-amount')).toContainText('600 sats')
  await app.getByText('Tap to Sign', { exact: true }).click()
}

test('two Arkade wallets settle one-time links, bills and reusable links over strfry', async ({ browser }) => {
  const info = await new RestOperatorProvider(operator).getInfo()
  expect(info.network).toBe('regtest')
  const merchant = await pair(browser, home)
  await merchant.app.getByPlaceholder('e.g. Coffee beans').fill('Regtest coffee')
  await merchant.app.getByLabel('Amount', { exact: true }).fill('600')
  await merchant.app.getByRole('button', { name: 'Create payment link' }).click()
  const url = await merchant.app.getByLabel('Share link').inputValue()
  expect(url.startsWith(home + '#pay/')).toBe(true)
  const guest = await pair(browser, url)
  await fund(guest.address)
  const { app, wallet } = guest
  await expect(wallet.getByTestId('main-balance')).toHaveText(/5\D?000/)
  const indexer = new RestIndexerProvider(operator)
  const script = hex.encode(ArkAddress.decode(merchant.address).pkScript)
  const transactions = new Map<string, number>()
  async function pay(amount: number, label: string) {
    await expect(app.getByText(merchant.address, { exact: true })).toBeVisible()
    const approve = 'Pay ' + amount + ' sats'
    await app.getByRole('button', { name: approve, exact: true }).click()
    await wallet.getByRole('button', { name: 'Review', exact: true }).click()
    const prompt = wallet.getByRole('dialog')
    await expect(
      prompt
        .getByText('“Collect - ' + label + '”', { exact: true })
        .filter({ visible: true })
        .first(),
    ).toBeVisible()
    await expect(prompt.getByText(merchant.address, { exact: true })).toBeVisible()
    await prompt.getByText('Details', { exact: true }).scrollIntoViewIfNeeded()
    await prompt.getByRole('button', { name: approve, exact: true }).click()
    if ([...transactions.values()].includes(amount)) {
      await expect(prompt.getByRole('heading', { name: 'Pay again?', exact: true })).toBeVisible()
      await expect(prompt.getByText(merchant.address, { exact: true })).toBeVisible()
      await prompt.getByRole('button', { name: 'Pay again', exact: true }).click()
    }
    await expect(prompt.getByText('Paid ' + amount + ' sats', { exact: true })).toBeVisible()
    await prompt.getByRole('button', { name: 'Done', exact: true }).click()
    await expect(app.getByText('Payment sent')).toBeVisible()
    await app.getByText('Transaction ID', { exact: true }).click()
    const txid = await app.locator('details code').innerText()
    expect(transactions.has(txid)).toBe(false)
    transactions.set(txid, amount)
    await expect
      .poll(
        async () => new Map((await indexer.getVtxos({ scripts: [script] })).vtxos.map((row) => [row.txid, row.value])),
      )
      .toEqual(transactions)
  }
  await pay(600, 'Regtest coffee')
  await expect(merchant.app.getByText('600 sats received · 1 payment')).toBeVisible()
  const other = await browser.newPage()
  await other.goto(url)
  await expect(other.getByText('This request has already been paid.')).toBeVisible()
  const owner = merchant.app
  await owner.getByRole('link', { name: 'Split a bill' }).click()
  await owner.getByLabel('Bill name').fill('Lunch')
  await owner.getByLabel('Bill total', { exact: true }).fill('1800')
  await owner.getByRole('button', { name: 'Create bill' }).click()
  await app.goto(await owner.getByLabel('Share link').inputValue())
  await app.getByRole('button', { name: /Guest 2/ }).click()
  await pay(600, 'Lunch / Guest 2')
  await expect(owner.getByRole('listitem').filter({ hasText: 'Guest 2' })).toContainText('Paid')
  await expect(owner.getByRole('listitem').filter({ hasText: 'Guest 1' })).toContainText('Open')
  await owner.getByRole('link', { name: 'Payment links' }).click()
  await owner.getByRole('button', { name: 'Reusable' }).click()
  await owner.getByPlaceholder('e.g. Coffee beans').fill('Refills')
  await owner.getByLabel('Amount', { exact: true }).fill('700')
  await owner.getByRole('button', { name: 'Create payment link' }).click()
  const reusable = await owner.getByLabel('Share link').inputValue()
  const manage = owner.url()
  await owner.goto('about:blank')
  await app.goto(reusable)
  await pay(700, 'Refills')
  await app.getByRole('button', { name: 'Pay again' }).click()
  await pay(700, 'Refills')
  await owner.goto(manage)
  await expect(owner.getByText('1,400 sats received · 2 payments')).toBeVisible()
  await owner.getByRole('link', { name: 'Split a bill' }).click()
  await owner.getByRole('button', { name: 'Group', exact: true }).click()
  await owner.getByLabel('Group name').fill('Trip')
  for (const [i, name, paid] of [
    [1, 'Alex', '1600'],
    [2, 'Sam', '800'],
  ] as const) {
    if (i === 2) await owner.getByText('Add expense').click()
    await owner.getByLabel('Expense ' + i).fill('Meal ' + i)
    await owner.getByLabel('Price ' + i).fill(paid)
    await owner.getByLabel('Paid by ' + i).selectOption({ label: name })
  }
  await owner.getByText('Use my wallet for Alex').click()
  await owner.getByText('Create settlement').click()
  await app.goto(await owner.getByLabel('Share link').inputValue())
  await app.getByRole('button', { name: /Jo → Alex/ }).click()
  await pay(800, 'Trip / Jo to Alex')
  await expect(owner.getByText('800 sats settled · 1 payment')).toBeVisible()
  await Promise.all([other.context(), app.context(), merchant.app.context()].map((c) => c.close()))
})

test('Arkade app links return the receiving address and settle the selected share without pairing', async ({
  browser,
}) => {
  expect((await new RestOperatorProvider(operator).getInfo()).network).toBe('regtest')
  const returnRequests: boolean[] = []
  async function recipient() {
    const app = await newWallet(browser)
    app.on('request', (req) => {
      if (req.isNavigationRequest() && req.url().startsWith(home)) returnRequests.push(!new URL(req.url()).search)
    })
    await app.goto(home + '#split')
    await app.getByLabel('Bill name').fill('App link lunch')
    await app.getByLabel('Bill total', { exact: true }).fill('1800')
    await app.getByRole('button', { name: 'Connect wallet', exact: true }).click()
    await app.getByText('Use a private wallet redirect').click()
    await app.getByRole('button', { name: 'Open Arkade Wallet' }).click()
    const address = await app.getByTestId('app-intent-address').innerText()
    await app.getByTestId('app-intent-share').click()
    await expect(app.getByRole('dialog').locator('code')).toHaveText(address)
    await app.getByRole('button', { name: 'Addresses match' }).click()
    await expect(app.getByLabel('Bill name')).toHaveValue('App link lunch')
    return { app, address }
  }
  const merchant = await recipient()
  await merchant.app.getByRole('button', { name: 'Create bill' }).click()
  const link = await merchant.app.getByLabel('Share link').inputValue()
  const { app, address } = await recipient()
  await fund(address)
  await app.goto(link)
  await app.getByRole('button', { name: /Guest 2/ }).click()
  await approveInWallet(app)
  await app.getByText('600 sats sent. Tap to return to 127.0.0.1:4206', { exact: true }).click()
  await expect(app.getByText('Payment sent')).toBeVisible()
  expect(app.url() === link).toBe(true)
  expect(returnRequests.length).toBeGreaterThanOrEqual(5)
  expect(returnRequests.every(Boolean)).toBe(true)
  await expect(merchant.app.getByRole('listitem').filter({ hasText: 'Guest 2' })).toContainText('Paid')
  await expect(merchant.app.getByRole('listitem').filter({ hasText: 'Guest 1' })).toContainText('Open')
  await Promise.all([app.context().close(), merchant.app.context().close()])
})

test('manual return with the unified Receive link and a payment made without a callback', async ({ browser }) => {
  expect((await new RestOperatorProvider(operator).getInfo()).network).toBe('regtest')
  async function receive() {
    const app = await newWallet(browser)
    await app.evaluate(() =>
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async (value: string) => sessionStorage.setItem('test clipboard', value) },
      }),
    )
    const qr = app.getByTestId('receive-qr')
    const receiveButton = app.getByTestId('home-action-receive')
    await expect(async () => {
      if (await receiveButton.isVisible()) await receiveButton.click({ timeout: 3000 })
      await expect(qr).toBeVisible({ timeout: 5000 })
    }).toPass({ timeout: 30000 })
    await qr.click()
    const uri = await app.evaluate(() => sessionStorage.getItem('test clipboard')!)
    const address = new URL(uri).searchParams.get('ark')
    if (!address) throw Error('Missing Arkade address in wallet receive link.')
    return { app, address, uri }
  }
  const merchant = await receive()
  const owner = merchant.app
  await owner.goto(home)
  await owner.getByRole('button', { name: 'Connect wallet', exact: true }).click()
  await owner.getByLabel('Arkade receiving address').fill(merchant.uri)
  await owner.getByRole('button', { name: 'Check address' }).click()
  await expect(owner.getByRole('dialog').locator('code')).toHaveText(merchant.address)
  await owner.getByRole('button', { name: 'Addresses match' }).click()
  await owner.getByPlaceholder('e.g. Coffee beans').fill('Counter sale')
  await owner.getByLabel('Amount', { exact: true }).fill('600')
  await owner.getByRole('button', { name: 'Create payment link' }).click()
  const link = await owner.getByLabel('Share link').inputValue()
  const { app, address } = await receive()
  await fund(address)
  await app.goto(link)
  await approveInWallet(app)
  await expect(app.getByText('Payment sent', { exact: true })).toBeVisible()
  const indexer = new RestIndexerProvider(operator)
  const scripts = [hex.encode(ArkAddress.decode(merchant.address).pkScript)]
  await expect.poll(async () => (await indexer.getVtxos({ scripts })).vtxos.length).toBe(1)
  const { vtxos } = await indexer.getVtxos({ scripts })
  await app.goto(link)
  await app.getByLabel('Transaction ID').fill(vtxos[0].txid)
  await app.getByRole('button', { name: 'Check payment' }).click()
  await expect(owner.getByText('600 sats received · 1 payment')).toBeVisible()
  await Promise.all([app.context().close(), owner.context().close()])
})

async function newWallet(browser: Browser) {
  const context = await browser.newContext({ locale: 'en-US', reducedMotion: 'reduce' })
  const wallet = await context.newPage()
  await wallet.addInitScript(() =>
    localStorage.setItem(
      'config',
      JSON.stringify({
        ...JSON.parse(localStorage.getItem('config') ?? '{}'),
        currency: 'BTC',
        unit: 'sats',
      }),
    ),
  )
  await wallet.goto(walletUrl)
  await wallet.getByText('Create wallet', { exact: true }).click()
  await expect(wallet.getByText('Send', { exact: true })).toBeVisible()
  const dismiss = wallet.getByText('Dismiss', { exact: true })
  if (await dismiss.isVisible()) await dismiss.click()
  return wallet
}

async function pair(browser: Browser, url: string) {
  const wallet = await newWallet(browser)
  const app = await wallet.context().newPage()
  await app.goto(url)
  await app.getByRole('button', { name: url === home ? 'Connect wallet' : 'Connect to pay', exact: true }).click()
  if (url === home) await app.getByRole('button', { name: /Pair via Nostr/ }).click()
  const href = await app.getByRole('link', { name: /Open 127/ }).getAttribute('href')
  if (!href?.startsWith(walletUrl + '#')) throw Error('Unexpected wallet origin.')
  await wallet.bringToFront()
  await wallet.evaluate((link) => location.assign(link), href)
  await expect(wallet.getByRole('heading', { name: 'Connect this app?' })).toBeVisible()
  await wallet.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(wallet.getByRole('heading', { name: 'Check the address in the app' })).toBeVisible()
  const address = await app.getByRole('dialog').locator('code').innerText()
  await expect(wallet.getByText(address, { exact: true })).toBeVisible()
  await app.getByRole('button', { name: 'Addresses match' }).click()
  await wallet.getByRole('button', { name: 'Done', exact: true }).click()
  await expect(wallet.getByText('Send', { exact: true })).toBeVisible()
  return { wallet, app, address }
}
