export type Site = { network: string; operatorUrl: string; appUrl?: string; walletUrl?: string }

const defaults: Site[] = [
  { network: 'mutinynet', operatorUrl: 'https://mutinynet.arkade.sh', appUrl: 'https://arkade-wallet.pages.dev/' },
  { network: 'bitcoin', operatorUrl: 'https://arkade.computer', appUrl: 'https://arkade.money/' },
]

function endpoint(raw: string, protocol: 'https:' | 'wss:') {
  const url = new URL(raw)
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname)
  if (
    url.username ||
    url.password ||
    url.hash ||
    url.search ||
    (url.protocol !== protocol && !(local && url.protocol === protocol.replace('s:', ':')))
  )
    throw new Error('Invalid service address.')
  return url.href.replace(/\/$/, '')
}

// Both the browser and the build's content security policy use the same allowlist.
export function configuration(env: Record<string, string | undefined>) {
  const relays = (env.VITE_RELAYS || 'wss://nostr.arkade.sh,wss://relay.damus.io')
    .split(',')
    .map((s) => endpoint(s.trim(), 'wss:'))
  const single = env.VITE_NETWORK || env.VITE_OPERATOR_URL || env.VITE_WALLET_URL || env.VITE_APP_LINK_URL
  if (!single) return { sites: defaults, relays }
  const network = env.VITE_NETWORK || 'mutinynet'
  const builtin = defaults.find((s) => s.network === network)
  const operatorUrl = endpoint(env.VITE_OPERATOR_URL || builtin?.operatorUrl || '', 'https:')
  const walletUrl = env.VITE_WALLET_URL ? endpoint(env.VITE_WALLET_URL, 'https:') + '/' : undefined
  const appUrl = env.VITE_APP_LINK_URL
    ? endpoint(env.VITE_APP_LINK_URL, 'https:') + '/'
    : operatorUrl === builtin?.operatorUrl
      ? builtin.appUrl
      : undefined
  return { sites: [{ network, operatorUrl, appUrl, walletUrl }] as Site[], relays }
}

export const networkLabel = (name: string) =>
  name === 'bitcoin' ? 'Bitcoin mainnet' : name === 'mutinynet' ? 'Mutinynet' : name
