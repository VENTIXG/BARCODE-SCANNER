/**
 * A small mail server for the tests: speaks enough SMTP for Nodemailer, keeps what it receives,
 * and can be told to refuse a sign-in, a recipient, or (for a while) every message.
 */
import net from 'node:net';
import type { AddressInfo } from 'node:net';

export interface Received {
  from: string;
  to: string[];
  raw: string;
  headers: Record<string, string>;
  subject: string;
  text: string;
}

export interface FakeSmtpOptions {
  /** Advertise AUTH PLAIN and accept only these. */
  auth?: { user: string; pass: string };
  /** A reply such as '550 5.1.1 No such user' refuses that recipient. */
  rcpt?: (address: string) => string | null;
  /** A reply such as '451 4.3.0 Try again later' refuses the message after DATA. */
  data?: () => string | null;
}

export async function fakeSmtp(options: FakeSmtpOptions = {}) {
  const received: Received[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.setEncoding('utf8');
    let buffer = '';
    let inData = false;
    let authed = !options.auth;
    let current = { from: '', to: [] as string[], data: '' };
    const reply = (line: string) => socket.write(`${line}\r\n`);
    reply('220 fake.test ESMTP');
    socket.on('data', (chunk: string) => {
      buffer += chunk;
      let i: number;
      while ((i = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            const refusal = options.data?.();
            if (refusal) reply(refusal);
            else {
              received.push(parse(current.from, current.to, current.data));
              reply('250 2.0.0 Queued');
            }
            current = { from: '', to: [], data: '' };
          } else current.data += `${line.startsWith('..') ? line.slice(1) : line}\r\n`;
          continue;
        }
        const verb = line.split(' ')[0].toUpperCase();
        if (verb === 'EHLO') socket.write(`250-fake.test\r\n${options.auth ? '250-AUTH PLAIN\r\n' : ''}250 8BITMIME\r\n`);
        else if (verb === 'HELO') reply('250 fake.test');
        else if (verb === 'AUTH') {
          const [, , payload] = line.split(' ');
          const [, user, pass] = Buffer.from(payload ?? '', 'base64').toString('utf8').split('\0');
          if (options.auth && user === options.auth.user && pass === options.auth.pass) {
            authed = true;
            reply('235 2.7.0 Authentication successful');
          } else reply('535 5.7.8 Authentication credentials invalid');
        } else if (verb === 'MAIL') {
          if (!authed) reply('530 5.7.0 Authentication required');
          else {
            current.from = /<(.*)>/.exec(line)?.[1] ?? '';
            reply('250 2.1.0 OK');
          }
        } else if (verb === 'RCPT') {
          const address = /<(.*)>/.exec(line)?.[1] ?? '';
          const refusal = options.rcpt?.(address);
          if (refusal) reply(refusal);
          else {
            current.to.push(address);
            reply('250 2.1.5 OK');
          }
        } else if (verb === 'DATA') {
          inData = true;
          reply('354 End data with <CR><LF>.<CR><LF>');
        } else if (verb === 'RSET') {
          current = { from: '', to: [], data: '' };
          reply('250 2.0.0 OK');
        } else if (verb === 'NOOP') reply('250 2.0.0 OK');
        else if (verb === 'QUIT') {
          reply('221 2.0.0 Bye');
          socket.end();
        } else reply('502 5.5.2 Command not recognized');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  return {
    port: (server.address() as AddressInfo).port,
    received,
    options,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise((r) => server.close(r));
    },
  };
}

// ---- Reading what was received (one text part, as the shop sends) ------------------------------

function parse(from: string, to: string[], raw: string): Received {
  const split = raw.indexOf('\r\n\r\n');
  const head = raw.slice(0, split).replace(/\r\n[ \t]+/g, ' ');
  const headers: Record<string, string> = {};
  for (const line of head.split('\r\n')) {
    const c = line.indexOf(':');
    if (c > 0) headers[line.slice(0, c).toLowerCase()] = line.slice(c + 1).trim();
  }
  const body = raw.slice(split + 4);
  const cte = (headers['content-transfer-encoding'] ?? '7bit').toLowerCase();
  const text =
    cte === 'base64'
      ? Buffer.from(body.replace(/\s+/g, ''), 'base64').toString('utf8')
      : cte === 'quoted-printable'
        ? quotedPrintable(body)
        : body;
  return { from, to, raw, headers, subject: words(headers.subject ?? ''), text: text.replace(/\r\n/g, '\n').replace(/\n$/, '') };
}

function quotedPrintable(s: string) {
  const bytes: number[] = [];
  const flat = s.replace(/=\r\n/g, '');
  for (let i = 0; i < flat.length; i++) {
    if (flat[i] === '=' && /^[0-9A-F]{2}$/i.test(flat.slice(i + 1, i + 3))) {
      bytes.push(parseInt(flat.slice(i + 1, i + 3), 16));
      i += 2;
    } else bytes.push(...Buffer.from(flat[i], 'utf8'));
  }
  return Buffer.from(bytes).toString('utf8');
}

/** RFC 2047 encoded words (=?UTF-8?B?...?= / =?UTF-8?Q?...?=), joined. */
export function words(s: string) {
  return s
    .replace(/\?=\s+=\?/g, '?==?')
    .replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=/gi, (_m, _cs, enc: string, data: string) =>
      enc.toUpperCase() === 'B' ? Buffer.from(data, 'base64').toString('utf8') : quotedPrintable(data.replace(/_/g, ' ')),
    );
}
