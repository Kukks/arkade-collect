import { Infinity as Repeat, Link2, ReceiptText, ArrowUpRight, Check } from 'lucide-react'
import { label, shares, sats, type Draft, type Share } from './model'
import { QR } from './ui'

function Lines() {
  return (
    <svg className='waves' viewBox='0 0 480 530' preserveAspectRatio='xMidYMid slice' fill='none' aria-hidden='true'>
      {Array.from({ length: 42 }, (_, i) => (
        <path
          key={i}
          stroke='currentColor'
          strokeWidth='.9'
          d={'M -25 ' + (98 + i * 8) + ' C 112 ' + (-173 + i * 22) + ' 293 ' + (590 - i * 23) + ' 517 ' + (70 + i * 9)}
        />
      ))}
      {Array.from({ length: 22 }, (_, i) => (
        <path
          key={i}
          stroke='currentColor'
          strokeWidth='.8'
          d={
            'M -20 ' + (315 + i * 9) + ' Q 110 ' + (660 - i * 6) + ' 240 ' + (430 + i * 4) + ' T 525 ' + (382 + i * 10)
          }
        />
      ))}
    </svg>
  )
}

export function divided(draft: Draft) {
  try {
    return shares({ ...draft, title: draft.title || 'Preview' })
  } catch {
    return []
  }
}
export function Ticket({ draft, code, paid = false }: { draft: Draft; code?: string; paid?: boolean }) {
  const isBill = draft.mode === 'split' || draft.mode === 'group'
  const parts: Share[] = isBill ? divided(draft) : []
  const due = isBill ? parts.reduce((s, n) => (n.mine ? s : s + n.amount), 0) : draft.total
  const valid = Number.isSafeInteger(due) && due > 0
  return (
    <aside aria-label={code ? 'Payment QR code' : 'Live preview'} className={'art ' + (isBill ? 'apricot' : '')}>
      <Lines />
      <span className='art-label'>{code ? 'Share request' : 'Live preview'}</span>
      <div className='paper'>
        <div className='paper-top'>
          <div className='stamp'>
            {paid ? <Check /> : isBill ? <ReceiptText /> : draft.mode === 'repeat' ? <Repeat /> : <Link2 />}
          </div>
          <span className='ticket-title'>{draft.title.trim() || (isBill ? 'Your bill' : 'Payment request')}</span>
          <div className={'big-number ' + (due >= 1e7 ? 'long' : '')}>
            {draft.mode === 'repeat' && draft.total === 0 ? (
              'Any amount'
            ) : (
              <>
                {valid ? due.toLocaleString('en-US') : '0'} <span>sats</span>
              </>
            )}
          </div>
          {isBill && (
            <span className='small'>
              {draft.mode === 'group'
                ? 'To settle'
                : parts.length
                  ? 'To collect from ' +
                    parts.filter((p) => !p.mine).length +
                    ' ' +
                    (parts.filter((p) => !p.mine).length === 1 ? 'person' : 'people')
                  : 'To collect'}
            </span>
          )}
        </div>
        <div className='perforation' />
        {code ? (
          <QR value={code} />
        ) : isBill ? (
          <div className='breakdown'>
            {(draft.mode === 'group' ? parts.map((part) => part.name) : draft.bill?.people)?.map((p, i) => (
              <div className='line' key={i}>
                <span>{p || 'Person ' + (i + 1)}</span>
                <b>{parts[i] ? sats(parts[i].amount) : '—'}</b>
              </div>
            ))}
          </div>
        ) : (
          <div className='paper-bottom'>
            <div className='line'>
              <span>Link type</span>
              <strong>{label(draft.mode)}</strong>
            </div>
            <div className='line'>
              <span>Pay with</span>
              <strong>Arkade Wallet</strong>
            </div>
            <svg
              className='barcode'
              viewBox='0 0 216 27'
              preserveAspectRatio='none'
              fill='currentColor'
              aria-hidden='true'
            >
              {Array.from({ length: 54 }, (_, i) => (
                <rect key={i} x={i * 4} width={[1, 2.4, 1.3, 3, 1, 1.8, 2.7][i % 7]} height={27} />
              ))}
            </svg>
          </div>
        )}
        {code && (
          <div className='paper-code'>
            {paid ? 'Paid' : label(draft.mode)}
            <ArrowUpRight />
          </div>
        )}
      </div>
      <span className='art-footer'>Collect &nbsp; / &nbsp; Arkade</span>
    </aside>
  )
}
