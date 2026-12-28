import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Check, LoaderCircle, Unplug, WalletCards } from 'lucide-react'
import { hex } from '@scure/base'
import {
  pairWallet,
  pairingLink,
  relayBus,
  resumeRelay,
  walletLink,
  webLink,
  type Connection,
  type RelayBinding,
} from '@arkade-os/connect'
import { id, isLightningAddress, receivingAddress, type Recipient } from './model'
import { pub, secret, now } from './wire'
import { appUrl, network, operator, relays, walletUrl } from './settings'
import { networkLabel } from './networks'
import { receiveAddress, recipientFor, type Editor, type Returned } from './handoff'
import { addressShort, CopyButton, Modal, QR } from './ui'
import { attempts } from './store'

type Saved = { link: string; key: string; binding: RelayBinding }
type Active = Connection & { service: string; cleanup: () => void }
const storageKey =
  'collect:wallet:' + new URL('.', location.href).pathname + (network === 'mutinynet' ? '' : ':' + network)
const receiveKey = storageKey + ':address'
const load = (): Saved | undefined => {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') ?? undefined
  } catch {
    return undefined
  }
}

export function useWallet(paying: boolean, returned: Returned) {
  const editor = useRef<Editor | undefined>(returned.editor)
  const [address, receive] = useState<Recipient | undefined>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(receiveKey) ?? 'null') ?? undefined
    } catch {
      return undefined
    }
  })
  const [proposed, propose] = useState(returned.recipient)
  const [pasted, paste] = useState('')
  const [account, set] = useState<Active>()
  const [modal, open] = useState(!!proposed)
  const [link, setLink] = useState('')
  const [confirm, ask] = useState<{ address: string; done: (ok: boolean) => void }>()
  const [err, error] = useState('')
  const [busy, wait] = useState(false)
  const [saved, save] = useState(load)
  const ctl = useRef<AbortController | null>(null)
  const active = useRef<Active | null>(null)
  function close() {
    paste('')
    propose(undefined)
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
    if (saved && !proposed) void start(saved)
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
    if (!account && !saved && !busy && !address && (!appUrl || paying)) void start()
  }
  async function redirect(installed: boolean) {
    wait(true)
    try {
      await receiveAddress(editor.current, installed)
    } catch {
      error('Could not open Arkade. Allow browser storage or try QR pairing.')
    } finally {
      wait(false)
    }
  }
  async function checkPasted() {
    const c = (ctl.current = new AbortController())
    wait(true)
    error('')
    try {
      const recipient = await recipientFor(receivingAddress(pasted))
      if (!c.signal.aborted) propose(recipient)
    } catch {
      if (!c.signal.aborted)
        error(
          'Could not verify this address. Check the network and paste a receiving address or unified link. Lightning invoices expire.',
        )
    } finally {
      if (ctl.current === c) {
        ctl.current = null
        wait(false)
      }
    }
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
  const recipient = account
    ? {
        address: account.info.arkade.payoutAddress,
        operator: account.info.arkade.operatorPubkey,
        network: account.info.arkade.network,
      }
    : address
  const title =
    confirm || proposed
      ? 'Compare addresses'
      : recipient
        ? 'Your wallet'
        : saved
          ? 'Reconnect wallet'
          : 'Connect wallet'
  const dialog = modal && (
    <Modal title={title} close={cancel}>
      <div className='stack'>
        {err && <p role='alert'>{err}</p>}
        {proposed ? (
          <>
            <p>
              {isLightningAddress(proposed.address) ? (
                <>
                  Check this Lightning address in your receiving wallet for {networkLabel(network)}. You’ll confirm each
                  payment in Collect after it arrives.
                </>
              ) : (
                <>
                  Check this {networkLabel(network)} receiving address against the one in Arkade Wallet before using it.
                </>
              )}
            </p>
            <code>{proposed.address}</code>
            <button
              className='primary'
              onClick={() => {
                sessionStorage.setItem(receiveKey, JSON.stringify(proposed))
                receive(proposed)
                close()
              }}
            >
              <Check />
              Addresses match
            </button>
            <button className='secondary' onClick={cancel}>
              Cancel
            </button>
          </>
        ) : account ? (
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
        ) : address ? (
          <>
            <p>
              Receiving on {networkLabel(network)}. This address is saved for this tab.{' '}
              {isLightningAddress(address.address)
                ? 'Confirm payments in Activity after you receive them.'
                : 'Each payment needs wallet approval.'}
            </p>
            <code>{address.address}</code>
            <button
              className='secondary'
              onClick={() => {
                sessionStorage.removeItem(receiveKey)
                receive(undefined)
                close()
              }}
            >
              <Unplug />
              Forget address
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
            <a className='secondary' href={webLink(link)}>
              Open installed Connect wallet
              <ArrowUpRight />
            </a>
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
        ) : appUrl && !paying && !saved ? (
          <>
            <p>
              Open <b>Receive</b> at{' '}
              <a
                className='font-semibold underline underline-offset-2'
                target='_blank'
                rel='noopener noreferrer'
                href={appUrl}
              >
                {new URL(appUrl).host}
              </a>
              . Paste an Arkade address, Lightning address or unified link for {networkLabel(network)}.
            </p>
            <label>
              Receiving address
              <input
                autoComplete='off'
                autoCapitalize='none'
                maxLength={2048}
                spellCheck={false}
                value={pasted}
                onChange={(e) => {
                  paste(e.target.value)
                  error('')
                }}
                placeholder='name@example.com or address'
              />
            </label>
            <button className='primary' disabled={!pasted.trim()} onClick={checkPasted}>
              Check address
            </button>
            <details>
              <summary>Use a private wallet redirect</summary>
              <div className='stack compact'>
                <p className='small'>
                  If your wallet does not support private returns, come back here and paste your address above.
                </p>
                <button className='secondary' onClick={() => redirect(false)}>
                  Open Arkade Wallet <ArrowUpRight />
                </button>
                <button className='secondary' onClick={() => redirect(true)}>
                  Open installed app <ArrowUpRight />
                </button>
              </div>
            </details>
            <button className='text-btn' onClick={() => start()}>
              Pair via Nostr with a QR code
            </button>
          </>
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
    recipient,
    editor,
    connect,
    dialog,
    button: (
      <button className='wallet-btn' onClick={connect}>
        <WalletCards />
        {recipient ? addressShort(recipient.address) : busy ? 'Connecting…' : saved ? 'Reconnect' : 'Connect wallet'}
      </button>
    ),
  }
}
