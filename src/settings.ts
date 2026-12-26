import { RestOperatorProvider, toXOnlySignerHex } from '@arkade-os/sdk'
import { requireValue } from './model'

function endpoint(raw: string, protocol: 'https:' | 'wss:') {
  const url = new URL(raw)
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname)
  requireValue(
    !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      (url.protocol === protocol || (local && url.protocol === protocol.replace('s:', ':'))),
    'Invalid service address.',
  )
  return url.href.replace(/\/$/, '')
}
export const operatorUrl = endpoint(import.meta.env.VITE_OPERATOR_URL || 'https://mutinynet.arkade.sh', 'https:')
export const relays = (import.meta.env.VITE_RELAYS || 'wss://nostr.arkade.sh,wss://relay.damus.io')
  .split(',')
  .map((s: string) => endpoint(s.trim(), 'wss:'))
export const walletUrl = import.meta.env.VITE_WALLET_URL
  ? endpoint(import.meta.env.VITE_WALLET_URL, 'https:') + '/'
  : ''
export const network = import.meta.env.VITE_NETWORK || 'mutinynet'

export async function operator() {
  const remote = await new RestOperatorProvider(operatorUrl).getInfo()
  requireValue(remote.network === network, 'Operator network mismatch. Check this site’s configuration.')
  return { network, operator: toXOnlySignerHex(remote.signerPubkey) }
}
