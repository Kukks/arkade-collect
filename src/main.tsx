import ReactDOM from 'react-dom/client'
import { useEffect, useState, type MutableRefObject } from 'react'
import { ArrowLeft, History, Link2, ReceiptText, Radio } from 'lucide-react'
import { relayBus, type EventBus } from '@arkade-os/connect'
import '@fontsource-variable/dm-sans/index.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import './style.css'
import { type Book, changes, books } from './store'
import { sync, type Wallet } from './pay'
import { appPage, invalidNetwork, mainnet, network, relays, sites, siteFor } from './settings'
import { networkLabel } from './networks'
import { isWalletReturn, takeReturn, type Editor, type Returned } from './handoff'
import type { Recipient } from './model'
import { serve } from './host'
import { useWallet } from './wallet'
import { Create } from './create'
import { Activity, Manage } from './manage'
import { Checkout } from './checkout'

export type Tools = {
  bus: EventBus
  account?: Wallet
  connect: () => void
  recipient?: Recipient
  editor: MutableRefObject<Editor | undefined>
}
const section = () => location.hash.slice(1) || 'links'
const nav = [
  ['links', 'Payment links', Link2],
  ['split', 'Split a bill', ReceiptText],
  ['activity', 'Activity', History],
] as const

function App({ returned }: { returned: Returned }) {
  const [page, go] = useState(section)
  const [online, setOnline] = useState(false)
  const [records, save] = useState<Book[]>()
  const [error, warn] = useState(returned.notice ?? '')
  const [bus] = useState(() => relayBus(relays, { onState: setOnline }))
  const pay = page.startsWith('pay/')
  const wallet = useWallet(pay, returned)
  const tools: Tools = {
    bus,
    account: wallet.account,
    connect: wallet.connect,
    recipient: wallet.recipient,
    editor: wallet.editor,
  }
  useEffect(() => {
    if (returned.receipt)
      void sync(bus, returned.receipt).catch(() => warn('The wallet replied. Use Resend update to notify the creator.'))
  }, [bus, returned.receipt])
  useEffect(() => {
    function route() {
      if (isWalletReturn()) return handleReturn()
      warn('')
      go(section())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', route)
    // Back from an external wallet may restore a stale page from the browser cache.
    function restore(event: PageTransitionEvent) {
      if (event.persisted) location.reload()
    }
    window.addEventListener('pageshow', restore)
    const refresh = () => books().then(save, () => warn('Allow local storage in this browser to use Collect.'))
    void refresh()
    changes.addEventListener('change', refresh)
    return () => {
      changes.removeEventListener('change', refresh)
      window.removeEventListener('hashchange', route)
      window.removeEventListener('pageshow', restore)
      bus.close()
    }
  }, [bus])
  const ids =
    records
      ?.filter((b) => siteFor(b.doc.network))
      .map((b) => b.id)
      .sort()
      .join(',') ?? ''
  useEffect(
    () =>
      serve(bus, ids ? ids.split(',') : [], () =>
        warn('A Nostr update failed. Open the request in Activity to republish.'),
      ),
    [bus, ids],
  )
  const visible = records?.filter((b) => b.doc.network === network)
  const b = visible?.find((b) => page === 'manage/' + b.id)
  const other = sites.find((s) => s.network !== network)
  const active = page.startsWith('manage/') ? 'activity' : page
  return (
    <>
      <div className='top'>
        <div className='shell bar'>
          <a className='wordmark' href='#links'>
            <img width='38' height='38' src='./mark.svg' alt='' />
            Collect
          </a>
          {!pay && (
            <nav>
              {nav.map(([key, label, Icon]) => (
                <a key={key} href={'#' + key} aria-current={active === key ? 'page' : undefined}>
                  <Icon />
                  {label}
                </a>
              ))}
            </nav>
          )}
          {wallet.button}
        </div>
        {(mainnet || other) && (
          <div className={'chain ' + (mainnet ? 'real' : '')}>
            <div className='shell line'>
              <span>
                {networkLabel(network)} · {mainnet ? 'Real bitcoin' : 'Test sats'}
              </span>
              {other && !pay && !b && (
                <a href={appPage(page, other.network)}>Switch to {networkLabel(other.network)}</a>
              )}
            </div>
          </div>
        )}
      </div>
      <main className='shell'>
        {error && (
          <p className='mb-4' role='alert'>
            {error}
          </p>
        )}
        {pay ? (
          <Checkout key={page} tools={tools} path={page.slice(4)} clearNotice={() => warn('')} />
        ) : page === 'links' || page === 'split' ? (
          <Create key={page} tools={tools} split={page === 'split'} />
        ) : !visible ? (
          <p>Opening local activity…</p>
        ) : page === 'activity' ? (
          <Activity records={visible} />
        ) : b ? (
          <Manage b={b} tools={tools} />
        ) : (
          <div className='narrow stack'>
            <h2>Request unavailable here</h2>
            <p>Use the shared payment link or open the original browser.</p>
            <a href='#links' className='text-btn'>
              <ArrowLeft />
              Payment links
            </a>
          </div>
        )}
      </main>
      <footer className='shell line'>
        <span className='flex items-center gap-2'>
          <Radio />
          {online ? 'Nostr connected' : 'Connecting to Nostr…'}
        </span>
        <span>
          Arkade Connect <span aria-hidden='true'>·</span> {network}
        </span>
      </footer>
      {wallet.dialog}
    </>
  )
}

const root = ReactDOM.createRoot(document.getElementById('root')!)
function handleReturn() {
  root.render(<main className='shell'>Checking Arkade Wallet response…</main>)
  void takeReturn().then((returned) => root.render(<App returned={returned} />))
}
if (invalidNetwork) {
  const home = appPage('links')
  history.replaceState(null, '', '?network=unsupported')
  root.render(
    <main className='shell'>
      <p role='alert'>Unsupported network. Ask for the original link.</p>
      <a className='text-btn' href={home}>
        Return to Collect
      </a>
    </main>,
  )
} else if (isWalletReturn()) {
  handleReturn()
} else {
  root.render(<App returned={{}} />)
}
