import { test, expect, type Page, type Browser } from '@playwright/test'
import { setup, assertQR } from './fixture'

let site: Awaited<ReturnType<typeof setup>>
test.beforeAll(async () => {
  test.setTimeout(150000)
  site = await setup()
})
test.afterAll(() => site?.close())
const problems: string[] = []
test.afterEach(() => expect(problems.splice(0)).toEqual([]))
async function open(browser: Browser, url: string, mobile = false) {
  const page = await browser.newPage({ viewport: mobile ? { width: 390, height: 844 } : { width: 1400, height: 910 } })
  page.on('pageerror', (err) => problems.push(err.name + ': ' + err.message.slice(0, 120)))
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(new URL(response.url()).pathname)
  })
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text().slice(0, 120))
  })
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (value: string) => sessionStorage.setItem('test clipboard', value) },
    }),
  )
  await page.goto(url)
  await expect(page.getByText('Nostr connected')).toBeVisible()
  return page
}
async function capture(page: Page, name: string) {
  await page.evaluate(() => document.fonts.ready)
  expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: 'test-results/' + name + '.png', fullPage: true })
}
async function create(page: Page, name = 'Create payment link') {
  await page.getByRole('button', { name }).click()
  const link = page.getByLabel('Share link')
  await expect(link).toBeVisible()
  const url = await link.inputValue()
  expect(url.startsWith(site.url + '#pay/')).toBe(true)
  await assertQR(page, url)
  return url
}
test('one group link settles two different wallets and rejects a receipt for the wrong recipient', async ({
  browser,
}) => {
  const host = await open(browser, site.url + '#split', true)
  await host.getByRole('button', { name: 'Group', exact: true }).click()
  await host.getByLabel('Group name').fill('Lisbon')
  await host.getByLabel('Expense 1').fill('Train')
  await host.getByLabel('Price 1').fill('4200')
  await host.getByLabel('Paid by 1').selectOption({ label: 'Alex' })
  await host.getByRole('button', { name: 'Add expense' }).click()
  await host.getByLabel('Expense 2').fill('Dinner')
  await host.getByLabel('Price 2').fill('3000')
  await host.getByLabel('Paid by 2').selectOption({ label: 'Sam' })
  await host.getByText('Save group draft').click()
  await host.reload()
  await host.getByRole('button', { name: 'Group', exact: true }).click()
  await expect(host.getByText('Owes 2,400 sats')).toBeVisible()
  await capture(host, 'group')
  const a = site.client(),
    b = site.client()
  await host.getByLabel('Alex’s receiving address').fill(a)
  await host.getByLabel('Sam’s receiving address').fill('bitcoin:?ark=' + b)
  const url = await create(host, 'Create settlement')
  const payer = await open(browser, url, true)
  await payer.getByRole('button', { name: /Jo → Alex/ }).click()
  await expect(payer.locator('code')).toHaveText(a)
  await site.pair(payer, false)
  site.delayIndex(true)
  await payer.getByRole('button', { name: 'Pay 1,800 sats' }).click()
  await expect(payer.getByText('Payment sent')).toBeVisible()
  await expect(host.getByText(/still need a matching output/)).toBeVisible()
  const entry = Array.from(site.ledger.values()).at(-1)!
  expect(entry.payment).toMatchObject({ amount: 1800, address: a })
  entry.payment.address = b
  site.delayIndex(false)
  await host.getByText('Republish and check receipts').click()
  await expect(host.getByText('Republish and check receipts')).toBeEnabled()
  await expect(host.getByText(/still need a matching output/)).toBeVisible()
  entry.payment.address = a
  await host.getByText('Republish and check receipts').click()
  await expect(host.getByText('1,800 sats settled · 1 payment')).toBeVisible()
  await payer.getByRole('button', { name: /Jo → Sam/ }).click()
  await expect(payer.locator('code')).toHaveText(b)
  await payer.getByRole('button', { name: 'Pay 600 sats' }).click()
  await expect(host.getByText('2,400 sats settled · 2 payments')).toBeVisible()
  expect(Array.from(site.ledger.values()).at(-1)?.payment).toMatchObject({ amount: 600, address: b })
  await host.getByRole('link', { name: 'Split a bill' }).click()
  await host.getByRole('button', { name: 'Group', exact: true }).click()
  await expect(host.getByLabel('Group name')).toHaveValue('')
  await Promise.all([host.close(), payer.close()])
})

test('a single-use link admits just one of two independent payers', async ({ browser }) => {
  const start = site.ledger.size
  const creator = await open(browser, site.url)
  await capture(creator, 'links')
  await creator.getByPlaceholder('e.g. Coffee beans').fill('Drawing workshop')
  await creator.getByRole('button', { name: '5,000' }).click()
  const destination = await site.pair(creator, true)
  const link = await create(creator)
  await capture(creator, 'created')
  const a = await open(browser, link, true)
  const b = await open(browser, link)
  await site.pair(a, false)
  await site.pair(b, false)
  await capture(a, 'checkout')
  await Promise.all([a, b].map((p) => p.getByRole('button', { name: 'Pay 5,000 sats' }).click()))
  await expect(creator.getByText('Collected', { exact: true })).toBeVisible()
  expect(site.ledger.size).toBe(start + 1)
  const last = Array.from(site.ledger.values()).at(-1)!
  expect(last.payment).toMatchObject({ amount: 5000, address: destination })
  const late = await open(browser, link)
  await expect(late.getByText('This request has already been paid.')).toBeVisible()
  await expect(late.getByText('Connect to pay')).toHaveCount(0)
  await creator.reload()
  await expect(creator.getByText('Collected', { exact: true })).toBeVisible()
  expect(JSON.stringify([...site.records.values()])).not.toContain('Drawing workshop')
  await Promise.all([a, b, creator, late].map((p) => p.close()))
})

test('reusable amount chosen by the payer, offline creator, replay after refresh', async ({ browser }) => {
  const start = site.ledger.size
  const owner = await open(browser, site.url, true)
  await capture(owner, 'mobile')
  await owner.getByRole('button', { name: 'Reusable' }).click()
  await owner.getByPlaceholder('e.g. Coffee beans').fill('Tip jar')
  await owner.getByLabel('Let the payer choose').check()
  await site.pair(owner, true)
  const url = await create(owner)
  const manage = owner.url()
  await owner.goto('about:blank')
  const payer = await open(browser, url)
  await site.pair(payer, false)
  for (const amount of ['700', '820']) {
    await payer.getByLabel('Payment amount').fill(amount)
    await payer.getByRole('button', { name: 'Pay ' + amount + ' sats' }).click()
    await expect(payer.getByText('Payment sent')).toBeVisible()
    if (amount === '700') {
      await payer.reload()
      await expect(payer.getByText('Payment sent')).toBeVisible()
      await payer.getByRole('button', { name: 'Pay again' }).click()
    }
  }
  await owner.goto(manage)
  await expect(owner.getByText('1,520 sats received · 2 payments')).toBeVisible()
  expect(site.ledger.size).toBe(start + 2)
  await owner.close()
  await payer.close()
})

test('itemized bill with a host share, receipt import, decline and retry', async ({ browser }) => {
  const host = await open(browser, site.url + '#split')
  await host.getByLabel('Bill name').fill('Friday lunch')
  await host.getByLabel('Person 2').fill('Alex')
  await host.getByLabel('Person 3').fill('Sam')
  await host.getByRole('button', { name: 'By item' }).click()
  await host.getByRole('button', { name: 'Import receipt' }).click()
  await host.getByRole('dialog').getByRole('textbox').fill('Soup 3000\nBread 600\nTOTAL 3600')
  await host.getByRole('button', { name: 'Review 2 items' }).click()
  await host.locator('.item').last().getByRole('button', { name: 'Me', exact: true }).click()
  await host.getByLabel('Tax and tip').fill('360')
  await capture(host, 'bill')
  await site.pair(host, true)
  const url = await create(host, 'Create bill')
  const alex = await open(browser, url, true)
  await alex.getByText('View 2 receipt items').click()
  await capture(alex, 'shares')
  await expect(alex.getByRole('button', { name: 'Connect to pay' })).toHaveCount(0)
  await alex.getByRole('button', { name: /Alex/ }).click()
  let accept = false
  await site.pair(alex, false, () => accept)
  await alex.getByRole('button', { name: 'Pay 1,430 sats' }).click()
  await expect(alex.getByText(/Payment declined/)).toBeVisible()
  await expect(host.getByText('Reserved')).toHaveCount(0)
  accept = true
  site.delayIndex(true)
  try {
    await alex.getByRole('button', { name: 'Pay 1,430 sats' }).click()
    await expect(host.getByText(/still need a matching output/)).toBeVisible()
    await expect(host.getByText('Paid', { exact: true })).toHaveCount(0)
  } finally {
    site.delayIndex(false)
  }
  await expect(host.getByText('1,430 sats received · 1 payment')).toBeVisible()
  await expect(host.getByText('Paid', { exact: true })).toBeVisible()
  await expect(host.getByText('Open', { exact: true })).toBeVisible()
  expect(Array.from(site.ledger.values()).at(-1)?.payment.label).toBe('Collect - Friday lunch / Alex')
  await alex.reload()
  await expect(alex.getByRole('button', { name: /Alex/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(alex.getByText('Payment sent')).toBeVisible()
  await host.close()
  await alex.close()
})

test('a photographed receipt is read locally and remains editable before publishing', async ({ browser }) => {
  const page = await open(browser, site.url + '#split', true)
  const requests: string[] = []
  page.on('request', (req) => requests.push(req.url()))
  const photo = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 740
    canvas.height = 360
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, 740, 360)
    ctx.fillStyle = 'black'
    ctx.font = '42px monospace'
    ctx.fillText('Coffee  4.50', 75, 90)
    ctx.fillText('Muffin  5.50', 75, 165)
    ctx.fillText('TOTAL  10.00', 75, 255)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.getByRole('button', { name: 'By item' }).click()
  await page.getByLabel('My receipt uses decimal').check()
  await page.getByRole('button', { name: 'Import receipt' }).click()
  await page
    .getByLabel('Receipt photo')
    .setInputFiles({ name: 'cafe.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') })
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveValue(/Coffee/i, { timeout: 35000 })
  await page.getByRole('button', { name: 'Review 2 items' }).click()
  await expect(page.getByLabel('Price 1')).toHaveValue('4.50')
  await page.getByLabel('Price 1').fill('4.80')
  await page.getByLabel('Bill total').fill('8200')
  await capture(page, 'import')
  expect(requests.every((url) => url.startsWith(site.url) || url.startsWith('data:') || url.startsWith('blob:'))).toBe(
    true,
  )
  await page.close()
})
