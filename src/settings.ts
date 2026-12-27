import { RestOperatorProvider, toXOnlySignerHex } from '@arkade-os/sdk'
import { requireValue, sats, type Invoice, validAmount } from './model'
import { configuration } from './networks'

export const { sites, relays } = configuration(import.meta.env)
export const siteFor = (name: string) => sites.find((site) => site.network === name)
const choices = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).getAll('network')
const selected = choices.length === 0 ? sites[0] : choices.length === 1 ? siteFor(choices[0]) : undefined
export const invalidNetwork = !selected
export const { network, operatorUrl, appUrl, walletUrl } = selected ?? sites[0]
export const mainnet = network === 'bitcoin'
export function appPage(route: string, name = network) {
  const url = new URL(location.href)
  url.search = ''
  if (name !== sites[0].network || name === 'bitcoin') url.searchParams.set('network', name)
  url.hash = route
  return url.href
}

export async function operator() {
  requireValue(!invalidNetwork, 'Unsupported network.')
  const remote = await new RestOperatorProvider(operatorUrl).getInfo()
  requireValue(remote.network === network, 'Operator network mismatch. Check this site’s configuration.')
  const min = Number(remote.vtxoMinAmount)
  const max = Number(remote.vtxoMaxAmount)
  requireValue(
    Number.isSafeInteger(min) && Number.isSafeInteger(max) && min >= -1 && (max === -1 || max >= min),
    'Could not check the operator’s payment limits.',
  )
  return { network, operator: toXOnlySignerHex(remote.signerPubkey), min, max }
}

export async function checkDestination(
  recipient: Pick<Invoice, 'network' | 'operator'> | undefined,
  amounts: number[],
) {
  const op = await operator()
  requireValue(
    !recipient || (op.network === recipient.network && op.operator === recipient.operator),
    'This address uses a different network or operator.',
  )
  for (const amount of amounts) {
    requireValue(validAmount(amount), 'Enter a positive amount in whole sats.')
    requireValue(amount >= op.min, 'The operator requires at least ' + sats(op.min) + ' per payment.')
    requireValue(op.max === -1 || amount <= op.max, 'The operator allows up to ' + sats(op.max) + ' per payment.')
  }
  return { network: op.network, operator: op.operator }
}
