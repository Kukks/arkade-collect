import { defineConfig } from '@playwright/test'
import { existsSync } from 'node:fs'

const chrome = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
export default defineConfig({
  testDir: 'tests',
  testMatch: '*.spec.ts',
  workers: 1,
  reporter: 'line',
  timeout: 90_000,
  expect: { timeout: 12000 },
  use: {
    launchOptions: { executablePath: existsSync(chrome) ? chrome : undefined },
    trace: 'off',
    screenshot: 'off',
    video: 'off',
  },
})
