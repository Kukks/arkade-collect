import { defineConfig, loadEnv, type Plugin } from 'vite'
import { readFileSync } from 'node:fs'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'

const files: Record<string, string> = {
  'worker.min.js': 'tesseract.js/dist/worker.min.js',
  'core.js': 'tesseract.js-core/tesseract-core-lstm.wasm.js',
  'eng.traineddata.gz': '@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz',
}
function localOCR(): Plugin {
  return {
    name: 'local-ocr',
    configureServer(server) {
      server.middlewares.use('/ocr', (req, res, next) => {
        const file = req.url?.slice(1) ?? ''
        if (!Object.hasOwn(files, file)) return next()
        res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : 'application/gzip')
        res.end(readFileSync('node_modules/' + files[file]))
      })
    },
    generateBundle() {
      for (const [name, path] of Object.entries(files))
        this.emitFile({ type: 'asset', fileName: 'ocr/' + name, source: readFileSync('node_modules/' + path) })
    },
  }
}
export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd())
  const origins = [
    env.VITE_OPERATOR_URL || 'https://mutinynet.arkade.sh',
    ...(env.VITE_RELAYS || 'wss://nostr.arkade.sh,wss://relay.damus.io').split(','),
  ].map((s) => new URL(s).origin)
  const policy =
    "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; worker-src 'self'; img-src 'self' data: blob:; font-src 'self'; base-uri 'none'; form-action 'none'; connect-src 'self' " +
    origins.join(' ')
  return {
    base: './',
    plugins: [
      react(),
      tailwind(),
      localOCR(),
      {
        name: 'static-policy',
        transformIndexHtml(html) {
          return command === 'build'
            ? html.replace('<!--policy-->', '<meta http-equiv="Content-Security-Policy" content="' + policy + '">')
            : html
        },
      },
    ],
    build: { target: 'es2022', license: { fileName: 'third-party-licenses.txt' } },
  }
})
