import ReactDOM from 'react-dom/client'
import { useEffect, useState } from 'react'
import { ArrowLeft, History, Link2, ReceiptText, Radio } from 'lucide-react'
import { relayBus, type EventBus } from '@arkade-os/connect'
import '@fontsource-variable/dm-sans/index.css'
import '@fontsource/ibm-plex-mono/latin-500.css'
import './style.css'
import { type Book, changes, books } from './store'
import { type Wallet } from './pay'
import { network, relays } from './settings'
import { serve } from './host'
import { useWallet } from './wallet'
import { Create } from './create'
import { Activity, Manage } from './manage'
import { Checkout } from './checkout'

export type Tools = { bus: EventBus; account?: Wallet; connect: () => void }
const section = () => location.hash.slice(1) || 'links'
const nav = [
  ['links', 'Payment links', Link2],
  ['split', 'Split a bill', ReceiptText],
  ['activity', 'Activity', History],
] as const

function App() {
  const [page, go] = useState(section)
  const [online, setOnline] = useState(false)
  const [records, save] = useState<Book[]>()
  const [error, warn] = useState('')
  const [bus] = useState(() => relayBus(relays, { onState: setOnline }))
  const pay = page.startsWith('pay/')
  const wallet = useWallet(pay)
  const tools: Tools = { bus, account: wallet.account, connect: wallet.connect }
  useEffect(() => {
    function route() {
      go(section())
      window.scrollTo(0, 0)
    }
    window.addEventListener('hashchange', route)
    const refresh = () => books().then(save, () => warn('Allow local storage in this browser to use Collect.'))
    void refresh()
    changes.addEventListener('change', refresh)
    return () => {
      changes.removeEventListener('change', refresh)
      window.removeEventListener('hashchange', route)
      bus.close()
    }
  }, [bus])
  const ids =
    records
      ?.map((b) => b.id)
      .sort()
      .join(',') ?? ''
  useEffect(
    () =>
      serve(bus, ids ? ids.split(',') : [], () =>
        warn('A Nostr update failed. Open the request in Activity to republish.'),
      ),
    [bus, ids],
  )
  const b = records?.find((b) => page === 'manage/' + b.id)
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
      </div>
      <main className='shell'>
        {error && (
          <p className='mb-4' role='alert'>
            {error}
          </p>
        )}
        {pay ? (
          <Checkout key={page} tools={tools} path={page.slice(4)} />
        ) : page === 'links' || page === 'split' ? (
          <Create key={page} tools={tools} split={page === 'split'} />
        ) : !records ? (
          <p>Opening local activity…</p>
        ) : page === 'activity' ? (
          <Activity records={records} />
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

ReactDOM.createRoot(document.getElementById('root')!).render(<App />)
