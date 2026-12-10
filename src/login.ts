// Log in with X: the worker opens a Chromium browser on a new, private, temporary profile at X's
// login page, the person logs in there as usual, and the worker reads the two login cookies
// (auth_token and ct0) itself over the DevTools protocol (a plain WebSocket on 127.0.0.1, no
// dependency). Then it closes the browser and deletes the profile.
//
// The browser part is copied from slack-orca's src/session.ts (0.22.0), with its review fixes: a
// cancel ends every DevTools wait at once, a browser that does not quit is killed, the profile is
// deleted on every end, and profiles left by an earlier worker go at the next start.
import { dirname, join } from 'node:path'
import { cacheRoot } from './video.ts'
import { isCookieValue } from './xclient.ts'
import type { Cookies } from './xclient.ts'

type Coded = Error & { code?: string }
const coded = (code: string, message: string): Coded => Object.assign(new Error(message), { code })

/** Where the browser opens. */
export const LOGIN_URL = 'https://x.com/i/flow/login'
/** The only address whose cookies are read (DevTools gives the cookies a request there would send). */
const COOKIE_URLS = ['https://x.com/']
/** X's own pages (twitter.com sends to x.com): only their tabs are looked at. */
const X_PAGE = /^https:\/\/((www|mobile)\.)?(x|twitter)\.com\//

/**
 * auth_token and ct0 of x.com among the cookies DevTools gave, or null until both are there.
 * Cookies of any other domain are ignored, and values that could break the Cookie header too.
 */
export function xCookies(cookies: unknown): Cookies | null {
  if (!Array.isArray(cookies)) return null
  const pick = (name: string): string | null => {
    const found = cookies.find((c) => c && c.name === name && typeof c.value === 'string' && /^\.?x\.com$/.test(String(c.domain ?? '')))
    return found && isCookieValue(found.value) ? found.value : null
  }
  const authToken = pick('auth_token')
  const ct0 = pick('ct0')
  return authToken && ct0 ? { authToken, ct0 } : null
}

// ---------- the browser ----------

/**
 * Where the temporary login profiles go: the plugin's cache folder (macOS ~/Library/Caches/x-orca,
 * Linux ~/.cache/x-orca), only the person's own, next to the video cache. (A snap Chromium on Linux
 * cannot write there either; it is not supported.)
 */
export function profilesRoot(): string {
  return join(dirname(cacheRoot()), 'login')
}

export type Browser = { name: string; path: string }

/** Chromium browsers, in the order they are tried. */
export function browserCandidates(platform: string, home: string): Browser[] {
  if (platform === 'darwin') {
    const apps: [string, string][] = [
      ['Google Chrome', 'Google Chrome.app/Contents/MacOS/Google Chrome'],
      ['Brave', 'Brave Browser.app/Contents/MacOS/Brave Browser'],
      ['Microsoft Edge', 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'],
      ['Chromium', 'Chromium.app/Contents/MacOS/Chromium'],
      ['Arc', 'Arc.app/Contents/MacOS/Arc']
    ]
    return apps.flatMap(([name, rel]) => [{ name, path: `/Applications/${rel}` }, ...(home ? [{ name, path: `${home}/Applications/${rel}` }] : [])])
  }
  if (platform === 'linux') {
    const bins: [string, string][] = [
      ['Google Chrome', 'google-chrome'],
      ['Google Chrome', 'google-chrome-stable'],
      ['Brave', 'brave-browser'],
      ['Microsoft Edge', 'microsoft-edge'],
      ['Chromium', 'chromium'],
      ['Chromium', 'chromium-browser']
    ]
    return bins.map(([name, bin]) => ({ name, path: `/usr/bin/${bin}` }))
  }
  return []
}

export async function findBrowser(canRun?: (path: string) => Promise<boolean>): Promise<Browser | null> {
  const { homedir } = await import('node:os')
  const check =
    canRun ??
    (async (path: string) => {
      const fs = await import('node:fs')
      return fs.promises.access(path, fs.constants.X_OK).then(
        () => true,
        () => false
      )
    })
  for (const b of browserCandidates(process.platform, homedir())) if (await check(b.path)) return b
  return null
}

export type Child = { kill(signal?: string): void; exited: Promise<void>; gone(): boolean }
export type Launch = (file: string, args: string[]) => Promise<Child>

const launchBrowser: Launch = async (file, args) => {
  const { spawn } = await import('node:child_process')
  const child = spawn(file, args, { stdio: 'ignore' })
  let gone = false
  const exited = new Promise<void>((resolve) => {
    child.on('exit', () => ((gone = true), resolve()))
    child.on('error', () => ((gone = true), resolve()))
  })
  return {
    kill: (signal) => {
      try {
        child.kill(signal as NodeJS.Signals | undefined)
      } catch {
        // Already gone.
      }
    },
    exited,
    gone: () => gone
  }
}

/** The DevToolsActivePort file Chrome writes in its profile: the port and the browser's path. */
export function devtoolsAddress(text: string): string | null {
  const [port, path] = text.split(/\r?\n/)
  const n = Number(port)
  if (!Number.isInteger(n) || n < 1 || n > 65535 || !/^\/devtools\/browser\/[A-Za-z0-9-]+$/.test(path ?? '')) return null
  return `ws://127.0.0.1:${n}${path}`
}

/** A DevTools protocol connection: JSON over a WebSocket (Node's own, global since Node 22). */
export class Cdp {
  private next = 1
  private waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private ws: WebSocket
  private constructor(ws: WebSocket) {
    this.ws = ws
    ws.addEventListener('message', (event: MessageEvent) => {
      let msg: any
      try {
        msg = JSON.parse(String(event.data))
      } catch {
        return
      }
      const wait = typeof msg?.id === 'number' ? this.waiting.get(msg.id) : undefined
      if (!wait) return
      this.waiting.delete(msg.id)
      clearTimeout(wait.timer)
      if (msg.error) wait.reject(new Error(String(msg.error.message ?? 'DevTools error')))
      else wait.resolve(msg.result ?? {})
    })
    ws.addEventListener('close', () => this.failAll('The browser connection closed.'))
  }

  static open(url: string, timeoutMs = 10_000): Promise<Cdp> {
    const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
    if (!WS) return Promise.reject(coded('unavailable', "Orca's plugin host has no WebSocket (Node 22 or later is needed)."))
    if (!/^ws:\/\/127\.0\.0\.1:\d+\//.test(url)) return Promise.reject(coded('not_permitted', 'The browser must listen on 127.0.0.1.'))
    return new Promise((resolve, reject) => {
      const ws = new WS(url)
      const timer = setTimeout(() => (ws.close(), reject(coded('unavailable', 'The browser did not answer.'))), timeoutMs)
      ws.addEventListener('open', () => (clearTimeout(timer), resolve(new Cdp(ws))))
      ws.addEventListener('error', () => (clearTimeout(timer), reject(coded('unavailable', 'Cannot reach the browser.'))))
    })
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = 10_000): Promise<any> {
    if (this.ws.readyState !== 1) return Promise.reject(new Error('The browser connection closed.'))
    const id = this.next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => (this.waiting.delete(id), reject(new Error(`${method} timed out`))), timeoutMs)
      this.waiting.set(id, { resolve, reject, timer })
      this.ws.send(JSON.stringify(sessionId ? { id, method, params, sessionId } : { id, method, params }))
    })
  }

  private failAll(message: string): void {
    for (const [id, wait] of this.waiting) {
      clearTimeout(wait.timer)
      wait.reject(new Error(message))
      this.waiting.delete(id)
    }
  }

  close(): void {
    this.failAll('closed')
    try {
      this.ws.close()
    } catch {
      // Already closed.
    }
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    function done() {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
  })

export type LoginOptions = {
  browser: Browser
  timeoutMs: number
  signal: AbortSignal
  /** Asks X who these cookies are: true they work, false not (yet); throws to stop the login. */
  check: (cookies: Cookies) => Promise<boolean>
  launch?: Launch
  pollMs?: number
  /** After auth_token first shows, X replaces the guest ct0: the cookies are read again after this. */
  settleMs?: number
  /** Tests: where the temporary profile is made. */
  tmp?: string
}

/**
 * Opens the browser on a new, private, temporary profile at X's login page, waits until the person
 * has logged in (any way X offers, captcha and checks included), reads auth_token and ct0 of x.com
 * over DevTools, checks them, then closes the browser and deletes the profile. Codes: `timeout`,
 * `cancelled` (cancel, or the window closed), `unavailable` (the browser would not open), or what
 * `check` throws.
 */
export async function browserLogin(o: LoginOptions): Promise<Cookies> {
  const { mkdtemp, mkdir, chmod, readFile, rm } = await import('node:fs/promises')
  const root = o.tmp ?? profilesRoot()
  await mkdir(root, { recursive: true, mode: 0o700 })
  const dir = await mkdtemp(join(root, 'x-orca-login-'))
  let child: Child | null = null
  let cdp: Cdp | null = null
  try {
    await chmod(dir, 0o700)
    if (o.signal.aborted) throw coded('cancelled', 'The login was cancelled.')
    child = await (o.launch ?? launchBrowser)(o.browser.path, [
      `--user-data-dir=${dir}`,
      // 0: the browser picks a free port and writes it to DevToolsActivePort (no race for a port).
      '--remote-debugging-port=0',
      '--remote-debugging-address=127.0.0.1',
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-default-apps',
      '--disable-sync',
      '--new-window',
      LOGIN_URL
    ])
    // A cancel (or the worker stopping) closes the window at once, whatever the login waits on.
    const started = child
    o.signal.addEventListener('abort', () => started.kill('SIGTERM'), { once: true })
    const deadline = Date.now() + o.timeoutMs
    const stop = (): void => {
      if (o.signal.aborted) throw coded('cancelled', 'The login was cancelled.')
      if (child?.gone()) throw coded('cancelled', 'The browser window was closed before the login finished.')
      if (Date.now() > deadline) throw coded('timeout', 'No login within the time allowed.')
    }
    // The browser writes its DevTools address once it listens.
    let address: string | null = null
    const portDeadline = Date.now() + 30_000
    while (!address) {
      stop()
      if (Date.now() > portDeadline) throw coded('unavailable', `${o.browser.name} did not open its DevTools port.`)
      address = devtoolsAddress(await readFile(join(dir, 'DevToolsActivePort'), 'utf8').catch(() => ''))
      if (!address) await sleep(250, o.signal)
    }
    cdp = await Cdp.open(address)
    // A cancel ends every DevTools wait at once (the cleanup then closes the browser).
    const opened = cdp
    o.signal.addEventListener('abort', () => opened.close(), { once: true })
    const attached = new Map<string, string>()
    /** The auth_token value seen and when it first showed (ct0 is replaced just after a login). */
    let seen: { token: string; at: number } | null = null
    /** A pair X already refused: not asked again until one of them changes. */
    let refused = ''
    for (;;) {
      stop()
      const { targetInfos = [] } = await cdp.send('Target.getTargets').catch(() => ({ targetInfos: [] }))
      // Only from an x.com tab, and only the cookies a request to x.com would carry.
      const tab = (targetInfos as { targetId: string; type: string; url: string }[]).find((t) => t.type === 'page' && X_PAGE.test(t.url))
      let cookies: Cookies | null = null
      if (tab) {
        let sessionId = attached.get(tab.targetId)
        if (!sessionId) {
          sessionId = String((await cdp.send('Target.attachToTarget', { targetId: tab.targetId, flatten: true }).catch(() => ({}))).sessionId ?? '')
          if (sessionId) attached.set(tab.targetId, sessionId)
        }
        if (sessionId) {
          const got = await cdp.send('Network.getCookies', { urls: COOKIE_URLS }, sessionId).catch(() => null)
          if (got) cookies = xCookies(got.cookies)
          else attached.delete(tab.targetId)
        }
      }
      stop()
      if (!cookies) seen = null
      else if (!seen || seen.token !== cookies.authToken) seen = { token: cookies.authToken, at: Date.now() }
      else if (Date.now() - seen.at >= (o.settleMs ?? 2000)) {
        const pair = `${cookies.authToken}|${cookies.ct0}`
        if (pair !== refused) {
          // The check asks X (seconds, maybe more): a cancel does not wait for it.
          let no = () => undefined as void
          const cancelled = new Promise<never>((_, reject) => {
            no = () => reject(coded('cancelled', 'The login was cancelled.'))
            if (o.signal.aborted) no()
            else o.signal.addEventListener('abort', no, { once: true })
          })
          cancelled.catch(() => undefined)
          try {
            if (await Promise.race([o.check(cookies), cancelled])) return cookies
          } finally {
            o.signal.removeEventListener('abort', no)
          }
          refused = pair
        }
      }
      await sleep(o.pollMs ?? 1000, o.signal)
    }
  } finally {
    if (cdp) {
      await cdp.send('Browser.close', {}, undefined, 2000).catch(() => undefined)
      cdp.close()
    }
    if (child && !child.gone()) {
      const wait = (ms: number) => Promise.race([child!.exited, new Promise((r) => setTimeout(r, ms))])
      await wait(1000)
      if (!child.gone()) child.kill('SIGTERM')
      await wait(2000)
      if (!child.gone()) child.kill('SIGKILL')
      await wait(1000)
    }
    // The browser may still be writing as it quits: try again shortly.
    for (let i = 0; i < 3; i++) {
      try {
        await rm(dir, { recursive: true, force: true })
        break
      } catch {
        await new Promise((r) => setTimeout(r, 300))
      }
    }
  }
}

/**
 * Login profiles an earlier worker could not delete (Orca stopped it mid-cleanup): gone at the next
 * start. Only folders older than the longest login, so a login under way is never touched.
 */
export async function clearOldProfiles(tmp?: string, now = Date.now(), olderThanMs = 10 * 60_000): Promise<number> {
  const { readdir, stat, rm } = await import('node:fs/promises')
  const root = tmp ?? profilesRoot()
  let cleared = 0
  for (const name of await readdir(root).catch(() => [] as string[])) {
    if (!/^x-orca-login-[A-Za-z0-9]+$/.test(name)) continue
    const dir = join(root, name)
    const info = await stat(dir).catch(() => null)
    if (!info || now - info.mtimeMs < olderThanMs) continue
    await rm(dir, { recursive: true, force: true }).then(() => cleared++, () => undefined)
  }
  return cleared
}
