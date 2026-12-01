/**
 * Downloads from addresses given by people (feed URLs, image URLs) without letting them reach
 * the server's own network (SSRF): only http/https, no credentials in the URL, every address a
 * host name resolves to is checked when connecting (so DNS rebinding cannot switch it after the
 * check), redirects are followed by hand and checked the same way, with a time and size limit.
 * SHOP_FETCH_ALLOW_PRIVATE=true lifts the address check (tests, or a feed on a private network).
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export class FetchError extends Error {}

function v4Private(ip: string) {
  const [a, b] = ip.split('.').map(Number);
  return (
    a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b < 128) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32) ||
    (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224
  );
}
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) return v4Private(ip);
  const x = ip.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
  if (mapped) return v4Private(mapped[1]);
  return x === '::' || x === '::1' || x.startsWith('fc') || x.startsWith('fd') || /^fe[89ab]/.test(x) || x.startsWith('ff');
}

const allowPrivate = () => process.env.SHOP_FETCH_ALLOW_PRIVATE === 'true';

/** dns.lookup that refuses private addresses: used by the socket itself. */
function guardedLookup(hostname: string, options: dns.LookupOptions, cb: (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void) {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return cb(err, '');
    const list = addresses as dns.LookupAddress[];
    if (!allowPrivate() && list.some((a) => isPrivateAddress(a.address))) return cb(Object.assign(new Error(`${hostname} points to a private network address`), { code: 'EPRIVATE' }), '');
    if (options.all) return cb(null, list);
    cb(null, list[0].address, list[0].family);
  });
}

export interface Fetched {
  status: number;
  contentType: string;
  body: Buffer;
  finalUrl: string;
}

export async function fetchSafe(url: string, opts: { maxBytes: number; timeoutMs?: number; headers?: Record<string, string> }): Promise<Fetched> {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    let u: URL;
    try {
      u = new URL(current);
    } catch {
      throw new FetchError('Not a valid address');
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new FetchError('Only http and https addresses');
    if (u.username || u.password) throw new FetchError('Addresses with a user name or password are not accepted');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isPrivateAddress(host) && !allowPrivate()) throw new FetchError('Private network addresses are not accepted');
    const res = await new Promise<Fetched & { location?: string }>((resolve, reject) => {
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.request(
        u,
        { method: 'GET', lookup: guardedLookup as never, headers: { 'user-agent': 'eshop-feed/1', 'accept-encoding': 'identity', ...(opts.headers ?? {}) }, timeout: opts.timeoutMs ?? 20_000 },
        (r) => {
          const status = r.statusCode ?? 0;
          if (status >= 300 && status < 400 && r.headers.location) {
            r.resume();
            return resolve({ status, contentType: '', body: Buffer.alloc(0), finalUrl: u.toString(), location: r.headers.location });
          }
          const declared = Number(r.headers['content-length'] ?? 0);
          if (declared > opts.maxBytes) {
            r.destroy();
            return reject(new FetchError(`Larger than ${Math.round(opts.maxBytes / 1048576)} MB`));
          }
          const chunks: Buffer[] = [];
          let size = 0;
          r.on('data', (c: Buffer) => {
            size += c.length;
            if (size > opts.maxBytes) {
              r.destroy();
              reject(new FetchError(`Larger than ${Math.round(opts.maxBytes / 1048576)} MB`));
            } else chunks.push(c);
          });
          r.on('end', () => resolve({ status, contentType: String(r.headers['content-type'] ?? ''), body: Buffer.concat(chunks), finalUrl: u.toString() }));
          r.on('error', reject);
        },
      );
      req.on('timeout', () => req.destroy(new FetchError('No answer in time')));
      req.on('error', (e: NodeJS.ErrnoException) => reject(e.code === 'EPRIVATE' ? new FetchError(e.message) : e instanceof FetchError ? e : new FetchError(e.message)));
      req.end();
    });
    if (res.location) {
      current = new URL(res.location, u).toString();
      continue;
    }
    if (res.status !== 200) throw new FetchError(`The server answered ${res.status}`);
    return res;
  }
  throw new FetchError('Too many redirects');
}
