import { defineConfig } from '@playwright/test'
import config from './playwright.config'

if (!process.env.WALLET_DIR) throw Error('Point WALLET_DIR to the Connect-enabled wallet checkout.')
const common = { VITE_OPERATOR_URL: 'http://localhost:7070', VITE_NETWORK: 'regtest' }
export default defineConfig(config, {
  testDir: 'regtest',
  outputDir: 'test-results-regtest',
  timeout: 210_000,
  expect: { timeout: 35000 },
  use: { actionTimeout: 30000 },
  webServer: [
    {
      command: 'pnpm exec vite --host 127.0.0.1 --port 3002 --strictPort',
      cwd: process.env.WALLET_DIR,
      url: 'http://127.0.0.1:3002/',
      env: {
        ...common,
        VITE_CONNECT_ENABLED: 'true',
        VITE_NOSTR_RELAY_URL: 'ws://localhost:7777',
        VITE_EXECUTOR_ENABLED: 'false',
        VITE_DELEGATE_ENABLED: 'false',
      },
    },
    {
      command:
        'pnpm exec vite build --outDir dist-regtest && pnpm exec vite preview --outDir dist-regtest --host 127.0.0.1 --port 4206 --strictPort',
      url: 'http://127.0.0.1:4206/',
      timeout: 120_000,
      env: {
        ...common,
        VITE_WALLET_URL: 'http://127.0.0.1:3002',
        VITE_APP_LINK_URL: 'http://127.0.0.1:3002',
        VITE_RELAYS: 'ws://localhost:7777',
      },
    },
  ],
})
