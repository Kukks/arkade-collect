import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, X, QrCode } from 'lucide-react'

export function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const node = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = node.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return (
    <dialog
      aria-label={title}
      ref={node}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <div className='flex items-center justify-between gap-3 mb-4'>
        <h2>{title}</h2>
        <button className='icon' aria-label='Close' onClick={close}>
          <X />
        </button>
      </div>
      {children}
    </dialog>
  )
}

export function QR({ value, size = 196 }: { value: string; size?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    const node = canvas.current!
    let active = true
    setFailed(false)
    import('qrcode')
      .then(async ({ default: qr }) => {
        if (!active) return
        await qr.toCanvas(node, value, { width: size * 2, margin: 4, errorCorrectionLevel: 'M' })
        node.removeAttribute('style')
      })
      .catch(() => {
        if (active) setFailed(true)
      })
    return () => {
      active = false
    }
  }, [value, size])
  return failed ? (
    <p>Copy the link instead.</p>
  ) : (
    <canvas ref={canvas} aria-label='QR code' className={'qr ' + (size > 200 ? 'large' : '')} />
  )
}

export function CopyButton({
  value,
  label = 'Copy link',
  main = false,
}: {
  value: string
  label?: string
  main?: boolean
}) {
  const [copied, mark] = useState(false)
  const [failed, fail] = useState(false)
  useEffect(() => {
    if (!copied) return
    const t = setTimeout(() => mark(false), 2200)
    return () => clearTimeout(t)
  }, [copied])
  return (
    <>
      <button
        className={main ? 'primary' : 'secondary'}
        type='button'
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(value)
            mark(true)
            fail(false)
          } catch {
            fail(true)
          }
        }}
      >
        {copied ? <Check /> : <Copy />}
        {copied ? 'Copied' : label}
      </button>
      {failed && (
        <label>
          Copy this link manually
          <textarea readOnly value={value} onFocus={(e) => e.currentTarget.select()} />
        </label>
      )}
    </>
  )
}

export function ShowQR({ value }: { value: string }) {
  const [show, set] = useState(false)
  return (
    <>
      <button type='button' className='secondary' onClick={() => set(true)}>
        <QrCode />
        Show QR
      </button>
      {show && (
        <Modal title='Scan to pay' close={() => set(false)}>
          <QR size={264} value={value} />
          <p className='small'>Anyone with this link can see the shared details.</p>
        </Modal>
      )}
    </>
  )
}
export function alertText(error: unknown) {
  return error instanceof Error ? error.message : 'Something went wrong. Check your connection.'
}

export function addressShort(text: string) {
  if (text.length <= 15) return text
  return text.slice(0, 8) + '…' + text.slice(-6)
}
