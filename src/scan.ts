import { requireValue } from './model'

export async function scan(file: File, progress: (p: number) => void) {
  requireValue(
    /^image\/(jpeg|png|webp)$/.test(file.type) && file.size <= 16_000_000,
    'Choose a JPEG, PNG or WebP under 16 MB.',
  )
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(1, 2400 / Math.max(bitmap.width, bitmap.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(bitmap.width * scale)
  canvas.height = Math.round(bitmap.height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  const { createWorker, OEM } = await import('tesseract.js')
  const base = new URL('./ocr/', document.baseURI).href
  const worker = await createWorker('eng', OEM.LSTM_ONLY, {
    workerPath: base + 'worker.min.js',
    corePath: base + 'core.js',
    langPath: base.slice(0, -1),
    workerBlobURL: false,
    logger: ({ status, progress: p }) => {
      if (status === 'recognizing text') progress(Math.round(p * 100))
    },
  })
  try {
    return (await worker.recognize(canvas)).data.text
  } finally {
    await worker.terminate()
  }
}
