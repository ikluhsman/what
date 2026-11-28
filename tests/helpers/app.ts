// Starts the built app (.output) as its own process with an empty database in
// a temporary folder. Nothing here touches a running installation.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ENTRY = fileURLToPath(new URL('../../.output/server/index.mjs', import.meta.url))

/** The first account, created by the app on start. */
export const ADMIN = { username: 'admin', password: 'correct-horse-battery' }
/** A valid password for accounts the tests create. */
export const PASSWORD = 'a-long-enough-password'

export interface App {
  /** For calls from Node. */
  url: string
  /** For browsers, which trust "localhost" enough for the microphone and the sign-in cookie. */
  browserUrl: string
  wsUrl: string
  logs: () => string
  stop: () => Promise<void>
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number }
      srv.close(() => resolve(port))
    })
  })
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export async function startApp(env: Record<string, string> = {}): Promise<App> {
  if (!existsSync(ENTRY)) throw new Error('The app is not built. Run "npm run build" first (npm test does this for you).')
  const dataDir = await mkdtemp(join(tmpdir(), 'what-test-'))
  const port = await freePort()
  let output = ''
  const child = spawn(process.execPath, [ENTRY], {
    // A clean environment: none of the developer's own settings leak in.
    env: {
      PATH: process.env.PATH ?? '',
      NODE_ENV: 'production',
      NODE_NO_WARNINGS: '1',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATA_DIR: dataDir,
      NUXT_APP_SECRET: 'test-secret-0123456789-test-secret-0123456789',
      ADMIN_USERNAME: ADMIN.username,
      ADMIN_PASSWORD: ADMIN.password,
      STT_PROVIDER: 'local',
      STT_URL: 'ws://127.0.0.1:9/ws', // nothing listens here unless a test passes its own
      ...env
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  child.stdout.on('data', d => { output += d })
  child.stderr.on('data', d => { output += d })
  let exited = false
  const exit = new Promise<void>((resolve) => { child.once('exit', () => { exited = true; resolve() }) })

  const url = `http://127.0.0.1:${port}`
  const stop = async () => {
    if (!exited) {
      child.kill('SIGTERM')
      await Promise.race([exit, sleep(3000).then(() => { if (!exited) child.kill('SIGKILL') })])
      await exit
    }
    await rm(dataDir, { recursive: true, force: true })
  }

  // Ready when it answers and the first account exists (that is created just after it starts listening).
  const deadline = Date.now() + 20_000
  for (;;) {
    if (exited) { await stop(); throw new Error(`The app stopped while starting:\n${output}`) }
    const healthy = await fetch(`${url}/api/health`).then(r => r.ok, () => false)
    if (healthy && output.includes('Created admin account')) break
    if (Date.now() > deadline) { await stop(); throw new Error(`The app did not become ready:\n${output}`) }
    await sleep(50)
  }

  return { url, browserUrl: `http://localhost:${port}`, wsUrl: `ws://127.0.0.1:${port}`, logs: () => output, stop }
}
