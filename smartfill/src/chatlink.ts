/**
 * Side panel end of the SmartFill chat link (see chat-link/smartfill-link.mjs).
 * Every request is a POST: Chrome attaches the extension's Origin to POSTs, and the link refuses
 * any request without one.
 *
 * - Pairing: the user types the one-time code their chat AI shows; /link/pair trades it for a
 *   session token, kept only in chrome.storage.session (gone when the browser closes).
 * - Every (re)connect starts with /link/hello?c=<fresh nonce>; the link must answer with
 *   HMAC(token, nonce). Anything else on the port (an old link, another program) is not trusted.
 * - Requests carry the token as a bearer; jobs run concurrently, so a request that is waiting
 *   for the user's approval does not block the next one.
 * When nothing is listening it backs off quietly; the panel works the same without it.
 */

/** The one place the extension's link port is defined. Override per install with storage key `linkPort`. */
export const DEFAULT_LINK_PORT = 47321;

export type LinkStatus = 'off' | 'needs-pairing' | 'linked';
export type LinkHandler = (args: Record<string, unknown>) => Promise<unknown>;
export interface ChatLink {
  /** Returns null when linked, or a message for the user. */
  pair(code: string): Promise<string | null>;
  unlink(): Promise<void>;
}

type Job = { id: string; tool: string; args?: Record<string, unknown> };

const TOKEN_KEY = 'linkToken';
const PROOF_LABEL = 'smartfill-link/server-proof/v1/';
const enc = new TextEncoder();

const toHex = (b: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (s: string) => new Uint8Array((s.match(/../g) ?? []).map((x) => parseInt(x, 16)));

async function hmacHex(keyHex: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', fromHex(keyHex), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toHex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function startChatLink(
  handlers: Record<string, LinkHandler>,
  onStatus: (status: LinkStatus) => void,
  port = DEFAULT_LINK_PORT
): ChatLink {
  const base = `http://127.0.0.1:${port}/link`;
  const H = { 'X-SmartFill-Link': '1' };
  let status: LinkStatus = 'off';
  let token: string | null = null;
  let wake: (() => void) | null = null;

  const set = (s: LinkStatus) => {
    if (s !== status) {
      status = s;
      onStatus(s);
    }
  };
  const nap = (ms: number) =>
    new Promise<void>((r) => {
      const t = setTimeout(() => {
        wake = null;
        r();
      }, ms);
      wake = () => {
        clearTimeout(t);
        wake = null;
        r();
      };
    });
  const auth = () => ({ ...H, Authorization: `Bearer ${token}` });
  const saveToken = async (t: string | null) => {
    token = t;
    if (t) await chrome.storage.session.set({ [TOKEN_KEY]: t });
    else await chrome.storage.session.remove(TOKEN_KEY);
  };

  /** Is the process on the port the link we paired with? It must prove it holds our token. */
  async function handshake(): Promise<LinkStatus> {
    const c = toHex(crypto.getRandomValues(new Uint8Array(32)));
    if (!token) token = ((await chrome.storage.session.get(TOKEN_KEY))[TOKEN_KEY] as string | undefined) ?? null;
    const r = await fetch(`${base}/hello`, {
      method: 'POST',
      headers: { ...H, 'Content-Type': 'application/json' },
      // has: whether this panel still holds a token (Chrome erases it on restart; the link then pairs again).
      body: JSON.stringify({ c, has: Boolean(token) }),
      cache: 'no-store',
      signal: AbortSignal.timeout(3000),
    });
    if (!r.ok) throw new Error(`hello ${r.status}`);
    const hello = (await r.json()) as { name?: string; paired?: boolean; proof?: unknown };
    if (hello.name !== 'smartfill-link') throw new Error('not a SmartFill link');
    if (token && hello.paired && typeof hello.proof === 'string') {
      if (sameText(hello.proof, await hmacHex(token, PROOF_LABEL + c))) return 'linked';
    }
    if (token) await saveToken(null); // a new chat session, or not our link: pair again
    return 'needs-pairing';
  }

  async function runJob(job: Job): Promise<void> {
    let reply: { id: string; result?: unknown; error?: string };
    try {
      const h = handlers[job.tool];
      if (!h) throw new Error(`SmartFill does not know "${job.tool}". Update the extension.`);
      reply = { id: job.id, result: await h(job.args && typeof job.args === 'object' ? job.args : {}) };
    } catch (e) {
      reply = { id: job.id, error: e instanceof Error ? e.message : String(e) };
    }
    if (!token) return;
    await fetch(`${base}/reply`, {
      method: 'POST',
      headers: { ...auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify(reply),
    }).catch(() => {});
  }

  const loop = async () => {
    let delay = 2000;
    for (;;) {
      try {
        if (status !== 'linked') {
          const s = await handshake();
          set(s);
          delay = 2000;
          if (s !== 'linked') {
            await nap(4000); // keep checking: the link may restart, or the user may pair
            continue;
          }
        }
        const r = await fetch(`${base}/next`, { method: 'POST', headers: auth(), cache: 'no-store', signal: AbortSignal.timeout(30000) });
        if (r.status === 401 || r.status === 403) {
          await saveToken(null);
          set('needs-pairing');
          continue;
        }
        if (r.status !== 200) continue;
        const job = (await r.json()) as Job | null;
        if (job && typeof job.id === 'string' && typeof job.tool === 'string') void runJob(job);
      } catch {
        set('off');
        await nap(delay);
        delay = Math.min(delay * 2, 15000);
      }
    }
  };
  void loop();

  return {
    async pair(code: string) {
      const digits = code.replace(/\D/g, '');
      if (digits.length !== 8) return 'The code has 8 digits, like 1234-5678.';
      try {
        const r = await fetch(`${base}/pair`, {
          method: 'POST',
          headers: { ...H, 'Content-Type': 'application/json' },
          body: JSON.stringify({ code: digits }),
          signal: AbortSignal.timeout(5000),
        });
        const body = (await r.json().catch(() => ({}))) as { token?: unknown; error?: unknown };
        if (!r.ok || typeof body.token !== 'string' || !/^[0-9a-f]{64}$/.test(body.token)) {
          return typeof body.error === 'string' ? body.error : `Linking failed (${r.status}).`;
        }
        await saveToken(body.token);
        const s = await handshake();
        set(s);
        wake?.();
        return s === 'linked' ? null : 'The link did not confirm. Ask your chat AI for a new code.';
      } catch {
        return 'Your chat AI is not running the SmartFill link right now.';
      }
    },
    async unlink() {
      if (token) {
        await fetch(`${base}/unpair`, { method: 'POST', headers: auth(), signal: AbortSignal.timeout(3000) }).catch(() => {});
      }
      await saveToken(null);
      set('needs-pairing');
      wake?.();
      await sleep(0);
    },
  };
}
