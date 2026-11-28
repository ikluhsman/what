// A small HTTP client that keeps the sign-in cookie, one per pretend person.
import { ADMIN, PASSWORD, type App } from './app'

export interface Reply<T = any> { status: number, data: T }

export class Client {
  private cookies = new Map<string, string>()
  constructor(readonly base: string) {}

  async request<T = any>(method: string, path: string, body?: unknown): Promise<Reply<T>> {
    const headers: Record<string, string> = {}
    if (body !== undefined) headers['content-type'] = 'application/json'
    if (this.cookies.size) headers.cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ')
    const res = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' })
    for (const line of res.headers.getSetCookie()) {
      const pair = line.split(';')[0]!
      const at = pair.indexOf('=')
      const name = pair.slice(0, at)
      const value = pair.slice(at + 1)
      if (value) this.cookies.set(name, value)
      else this.cookies.delete(name)
    }
    const text = await res.text()
    let data: any = text
    try { data = JSON.parse(text) }
    catch { /* not JSON */ }
    return { status: res.status, data }
  }

  get<T = any>(path: string) { return this.request<T>('GET', path) }
  post<T = any>(path: string, body?: unknown) { return this.request<T>('POST', path, body) }
  put<T = any>(path: string, body?: unknown) { return this.request<T>('PUT', path, body) }
  patch<T = any>(path: string, body?: unknown) { return this.request<T>('PATCH', path, body) }
  delete<T = any>(path: string) { return this.request<T>('DELETE', path) }

  login(username: string, password: string) {
    return this.post('/api/auth/login', { username, password })
  }

  /** A second device for the same person: shares nothing with this client. */
  fresh() { return new Client(this.base) }
}

export async function signIn(app: App, username: string, password: string): Promise<Client> {
  const client = new Client(app.url)
  const r = await client.login(username, password)
  if (r.status !== 200) throw new Error(`Could not sign in as ${username}: ${r.status} ${JSON.stringify(r.data)}`)
  return client
}

export const signInAdmin = (app: App) => signIn(app, ADMIN.username, ADMIN.password)

/** Has the admin create an account, then signs in as that person. */
export async function addPerson(app: App, admin: Client, username: string, isAdmin = false): Promise<{ id: number, client: Client }> {
  const r = await admin.post('/api/admin/users', { username, password: PASSWORD, isAdmin })
  if (r.status !== 200) throw new Error(`Could not add ${username}: ${r.status} ${JSON.stringify(r.data)}`)
  return { id: r.data.id, client: await signIn(app, username, PASSWORD) }
}
