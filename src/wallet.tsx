import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, LoaderCircle, Unplug, WalletCards } from 'lucide-react'
import { hex } from '@scure/base'
import {
  pairWallet,
  pairingLink,
  relayBus,
  resumeRelay,
  walletLink,
  type Connection,
  type RelayBinding,
} from '@arkade-os/connect'
import { id } from './model'
import { pub, secret, now } from './wire'
import { network, operator, relays, walletUrl } from './settings'
import { addressShort, CopyButton, Modal, QR } from './ui'
import { attempts } from './store'

type Saved = { link: string; key: string; binding: RelayBinding }
type Active = Connection & { service: string; cleanup: () => void }
const storageKey = 'collect:wallet:' + new URL('.', location.href).pathname
const load = (): Saved | undefined => {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') ?? undefined
  } catch {
    return undefined
  }
}

export function useWallet(paying: boolean) {
  const [account, set] = useState<Active>()
  const [modal, open] = useState(false)
  const [link, setLink] = useState('')
  const [confirm, ask] = useState<{ address: string; done: (ok: boolean) => void }>()
  const [err, error] = useState('')
  const [busy, wait] = useState(false)
  const [saved, save] = useState(load)
  const ctl = useRef<AbortController | null>(null)
  const active = useRef<Active | null>(null)
  function close() {
    ctl.current?.abort()
    ask(undefined)
    setLink('')
    open(false)
    wait(false)
    error('')
  }
  async function start(resume?: Saved) {
    if (ctl.current && !ctl.current.signal.aborted) return
    const c = (ctl.current = new AbortController())
    const bus = relayBus(relays)
    wait(true)
    error('')
    try {
      let conn: Connection
      let record: Saved
      if (resume) {
        conn = await resumeRelay(bus, hex.decode(resume.key), resume.link, resume.binding, c.signal)
        record = resume
      } else {
        const op = await operator()
        c.signal.throwIfAborted()
        const key = secret()
        const uri = pairingLink({
          name: 'Collect',
          state: id(),
          pubkey: pub(key),
          relays,
          request_methods: paying ? ['get_info', 'ark_pay'] : ['get_info'],
          metadata: { arkade: { network, operatorPubkey: op.operator, url: location.origin } },
          expires_at: now() + 86400,
        })
        setLink(uri)
        const paired = await pairWallet(
          bus,
          hex.decode(key),
          uri,
          Date.now(),
          (info, signal) =>
            new Promise((resolve) => {
              signal.addEventListener('abort', () => resolve(false), { once: true })
              ask({ address: info.arkade.payoutAddress, done: resolve })
            }),
          c.signal,
        )
        record = { key, link: uri, binding: paired.binding }
        conn = paired
      }
      c.signal.throwIfAborted()
      sessionStorage.setItem(storageKey, JSON.stringify(record))
      save(record)
      const connected = {
        ...conn,
        service: record.binding.service,
        cleanup: () => {
          conn.close()
          bus.close()
        },
      }
      active.current = connected
      set(connected)
      ctl.current = null
      close()
    } catch {
      bus.close()
      if (c.signal.aborted) return
      ctl.current = null
      wait(false)
      ask(undefined)
      setLink('')
      error(
        resume
          ? 'Could not reach the saved wallet. Unlock it, check the connection and retry.'
          : 'Could not pair. Check the operator, relays and wallet network, then try again.',
      )
      open(true)
    }
  }
  useEffect(() => {
    if (saved) void start(saved)
    return () => {
      ctl.current?.abort()
      active.current?.cleanup()
    }
  }, [])
  const cancel = () => {
    confirm?.done(false)
    close()
  }
  function connect() {
    open(true)
    if (!account && !saved && !busy) void start()
  }
  async function disconnect(forget: boolean) {
    wait(true)
    try {
      const pending = (await attempts()).some((a) => a.service === saved?.binding.service && a.phase === 'pending')
      if (pending) {
        error('Resolve the pending payment on this connection before disconnecting.')
        return
      }
      if (account && !forget) await account.logout()
      account?.cleanup()
      active.current = null
      ctl.current?.abort()
      sessionStorage.removeItem(storageKey)
      save(undefined)
      set(undefined)
      close()
    } catch {
      error('Could not disconnect. Revoke Collect in your wallet before forgetting it here.')
    } finally {
      wait(false)
    }
  }
  const title = confirm ? 'Compare addresses' : account ? 'Your wallet' : saved ? 'Reconnect wallet' : 'Connect wallet'
  const dialog = modal && (
    <Modal title={title} close={cancel}>
      <div className='stack'>
        {err && <p role='alert'>{err}</p>}
        {account ? (
          <>
            <p>
              Connected to {network}.{' '}
              {account.info.methods.includes('ark_pay')
                ? 'Payments require approval in your wallet.'
                : 'This connection can only read your address.'}
            </p>
            <code>{account.info.arkade.payoutAddress}</code>
            <button className='secondary' disabled={busy} onClick={() => disconnect(false)}>
              <Unplug />
              Disconnect
            </button>
          </>
        ) : confirm ? (
          <>
            <p>Compare the full address with the one in your Arkade wallet. Only continue if they match.</p>
            <code>{confirm.address}</code>
            <button className='primary' onClick={() => confirm.done(true)}>
              <Check />
              Addresses match
            </button>
            <button className='secondary' onClick={cancel}>
              Cancel pairing
            </button>
          </>
        ) : link ? (
          <>
            <p>
              Scan with your Arkade wallet, or paste the private link in <b>Settings → Connected apps</b>. Leave your
              wallet open.
            </p>
            <QR value={link} size={264} />
            <p className='small'>
              Use a Connect-enabled {network} wallet. Collect requests your address
              {paying ? ' and permission to ask for payments' : ''}.
            </p>
            {walletUrl && (
              <a
                target='_blank'
                rel='noopener noreferrer'
                className='primary'
                href={walletLink(link, walletUrl + '#%s')}
              >
                Open {new URL(walletUrl).hostname}
                <ArrowUpRight />
              </a>
            )}
            <CopyButton label='Copy pairing link' value={link} main={!walletUrl} />
            <p className='small flex items-center justify-center gap-2'>
              <LoaderCircle className='spin' />
              Waiting for wallet
            </p>
          </>
        ) : busy ? (
          <p className='flex gap-2'>
            <LoaderCircle className='spin' />
            {saved ? 'Checking your connection…' : 'Contacting the operator…'}
          </p>
        ) : (
          <button className='primary' onClick={() => start(saved)}>
            Try again
          </button>
        )}
        {saved && (!account || err) && !busy && (
          <>
            <p className='small'>Forgetting this tab’s connection does not revoke access in your wallet.</p>
            <button className='text-btn' onClick={() => disconnect(true)}>
              Forget connection
            </button>
          </>
        )}
      </div>
    </Modal>
  )
  return {
    account,
    connect,
    dialog,
    button: (
      <button className='wallet-btn' onClick={connect}>
        <WalletCards />
        {account
          ? addressShort(account.info.arkade.payoutAddress)
          : busy
            ? 'Connecting…'
            : saved
              ? 'Reconnect'
              : 'Connect wallet'}
      </button>
    ),
  }
}
