import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { closeSync, constants, fstatSync, mkdirSync, openSync, writeFileSync } from 'node:fs';
import { verificationMail } from './identity-mail';

export type App = 'wallet' | 'pos';
export type Target = { app: 'pos'; tenant: string; login: string } | { app: 'wallet'; phone: string };
export type Data = Record<string, unknown>;
export class AuthError extends Error {
  constructor(public status: number) {
    super('identity');
  }
}
export const randomId = () => randomBytes(32).toString('base64url');
export const digits = (len: number) =>
  randomInt(10 ** len)
    .toString()
    .padStart(len, '0');
export const digest = (value: string) => createHash('sha256').update(value).digest();
export function field(value: unknown, pattern: RegExp) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new AuthError(400);
  return value;
}
function phoneMX(raw: unknown) {
  const value = field(raw, /^\+?[\d ().-]{10,25}$/).replace(/[ ().-]/g, '');
  const digits = field(value, /^(?:(?:\+?52)?\d{10})$/).slice(-10);
  return '52' + digits;
}
const accountKey = (value: unknown) => field(value, /^[a-zA-Z\d@_.-]{3,64}$/).toLowerCase();
export function target(app: App, data: Data): Target {
  return app === 'wallet'
    ? { app, phone: phoneMX(data.phone) }
    : { app, tenant: accountKey(data.tenant), login: accountKey(data.login) };
}
export const emailAddress = (value: unknown) =>
  field(value, /^(?=.{3,254}$)[A-Za-z0-9_+.%'-]{1,64}@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/).toLowerCase();
export type Purpose = 'signup' | 'link' | 'reset';
type Message = {
  app: App;
  purpose: Purpose;
  challenge: string;
  phone: string;
  email: string;
  emailCode: string;
  smsCode: string;
};
type Pending = { key: string; resetFor?: string; proof?: Buffer; expires: number; attempts: number };

// Keep the account SID in the URL even when authenticating with a revocable API key.
export function twilioConfig(env: Record<string, string | undefined>) {
  const {
    POINT_TWILIO_SID: sid,
    POINT_TWILIO_TOKEN: token,
    POINT_TWILIO_KEY_SID: key,
    POINT_TWILIO_KEY_SECRET: secret,
    POINT_TWILIO_FROM: from,
  } = env;
  if (!sid || !/^AC[a-fA-F0-9]{32}$/.test(sid) || !from || !/^\+[1-9]\d{7,14}$/.test(from)) return;
  if (key || secret) {
    if (!key || !/^SK[a-fA-F0-9]{32}$/.test(key) || !secret || /\s/.test(secret)) return;
    return { sid, from, user: key, password: secret };
  }
  if (token && !/\s/.test(token)) return { sid, from, user: sid, password: token };
}

export function brevoConfig(env: Record<string, string | undefined>) {
  const { POINT_BREVO_USER: user, POINT_BREVO_PASSWORD: pass, POINT_MAIL_FROM: sender } = env;
  if (!user || !/^[a-zA-Z0-9._+-]+@smtp-brevo\.com$/.test(user) || !pass || !/^\S{16,256}$/.test(pass))
    return;
  try {
    return { user, pass, sender: emailAddress(sender) };
  } catch {
    return;
  }
}

export function fallbackConfig(env: Record<string, string | undefined>) {
  const pass = env.POINT_RESEND_KEY;
  if (env.POINT_MAIL_FALLBACK === 'resend' && pass && /^re_[A-Za-z0-9_-]{16,253}$/.test(pass))
    return { host: 'smtp.resend.com', user: 'resend', pass };
}

function temporaryFailure(error: unknown) {
  const { code, responseCode } = (error ?? {}) as { code?: string; responseCode?: number };
  if (responseCode) return responseCode >= 400 && responseCode < 500;
  return ['ETIMEDOUT', 'ESOCKET', 'ECONNECTION', 'EDNS'].includes(code ?? '');
}

export function mailSender(env: Record<string, string | undefined>) {
  const mail = brevoConfig(env);
  if (!mail) return;
  const fallback = fallbackConfig(env);
  const recipients = env.POINT_MAIL_ALLOWLIST?.split(',').map((x) => x.trim().toLowerCase());
  return async (app: App, address: string, message: ReturnType<typeof verificationMail>) => {
    const email = emailAddress(address);
    if (recipients && !recipients.includes(email)) throw new AuthError(403);
    const name = app === 'wallet' ? 'Cobrario Wallet' : 'Cobrario';
    const { createTransport } = (await import('nodemailer')).default;
    const send = async (host: string, user: string, pass: string) => {
      const smtp = createTransport({
        host,
        port: 587,
        secure: false,
        requireTLS: true,
        tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
        dnsTimeout: 3000,
        connectionTimeout: fallback ? 3000 : 5000,
        greetingTimeout: fallback ? 3000 : 5000,
        socketTimeout: fallback ? 4000 : 8000,
        auth: { user, pass },
        disableFileAccess: true,
        disableUrlAccess: true,
      });
      await smtp.sendMail({ from: { name, address: mail.sender }, to: email, ...message });
    };
    try {
      await send('smtp-relay.brevo.com', mail.user, mail.pass);
    } catch (error) {
      // Never reroute permanent rejections. An ambiguous timeout can result
      // in two deliveries, both bound to the same single-use challenge.
      if (!fallback || !temporaryFailure(error)) throw new AuthError(503);
      await send(fallback.host, fallback.user, fallback.pass);
    }
  };
}

export function delivery(release: boolean) {
  if (!release) {
    if (process.env.POINT_IDENTITY_LOCAL !== '1') return;
    return async ({ app, purpose, challenge, emailCode, smsCode }: Message) => {
      mkdirSync('.tools', { recursive: true, mode: 0o700 });
      const fd = openSync(
        '.tools/identity-codes.jsonl',
        constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW,
        0o600,
      );
      try {
        const info = fstatSync(fd);
        if (!info.isFile() || (info.mode & 0o077) !== 0) throw new AuthError(503);
        writeFileSync(fd, JSON.stringify({ app, purpose, challenge, emailCode, smsCode }) + '\n');
      } finally {
        closeSync(fd);
      }
    };
  }
  const sms = twilioConfig(process.env);
  const sendMail = mailSender(process.env);
  if (!sendMail) return;
  return async ({ app, purpose, phone, email, emailCode, smsCode }: Message) => {
    if (app === 'wallet' && !sms) throw new AuthError(503);
    try {
      await sendMail(app, email, verificationMail(app, purpose, emailCode));
      if (app === 'wallet' && sms) {
        const response = await fetch(
          'https://api.twilio.com/2010-04-01/Accounts/' + sms.sid + '/Messages.json',
          {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(7000),
            headers: {
              Authorization: 'Basic ' + Buffer.from(sms.user + ':' + sms.password).toString('base64'),
            },
            body: new URLSearchParams({
              To: '+' + phone,
              From: sms.from,
              Body: 'Cobrario Wallet. Código ' + smsCode + '. Dura 10 min. No lo compartas.',
            }),
          },
        );
        await response.body?.cancel();
        if (!response.ok) throw new AuthError(503);
      }
    } catch (error) {
      if (error instanceof AuthError) throw error;
      throw new AuthError(503);
    }
  };
}

// Volatile, single-process challenges. A restart invalidates all pending proofs.
export function verification(
  release: boolean,
  deliver = delivery(release),
  clock = Date.now,
  emailOnly = false,
) {
  const pending = new Map<string, Pending>();
  const limits = new Map<string, number[]>();
  const context = (app: App, data: Data, purpose: Purpose) => {
    const contact = {
      email: emailAddress(data.email),
      phone: emailOnly && app === 'pos' ? '' : phoneMX(data.phone),
    };
    const account = target(app, data);
    const key = JSON.stringify([account, contact, purpose]);
    return { contact, account, key };
  };
  return {
    enabled: !!deliver,
    invalidateResets(account: Target) {
      const subject = JSON.stringify(account);
      for (const [id, record] of pending) if (record.resetFor === subject) pending.delete(id);
    },
    async send(app: App, data: Data) {
      if (!deliver) throw new AuthError(503);
      const purpose = field(data.purpose, /^(signup|reset|link)$/) as Purpose;
      const { contact, key, account } = context(app, data, purpose);
      const now = clock();
      for (const [id, record] of pending) if (record.expires <= now) pending.delete(id);
      for (const [key, times] of limits) if (times.at(-1)! <= now - 3600000) limits.delete(key);
      const subjects = [
        'total',
        contact.email,
        JSON.stringify(account),
        ...(contact.phone ? [contact.phone] : []),
      ];
      const next = new Map<string, number[]>();
      for (const subject of subjects) {
        const times = (limits.get(subject) ?? []).filter((t) => t > now - 3600000);
        if (
          subject === 'total'
            ? times.length >= 120 || times.filter((t) => t > now - 60000).length >= 12
            : times.length >= 5 || (times.length && times.at(-1)! > now - 60000)
        )
          throw new AuthError(429);
        next.set(subject, times);
      }
      for (const [subject, times] of next) limits.set(subject, [...times, now]);
      const challenge = randomId(),
        emailCode = digits(6);
      let smsCode = contact.phone ? digits(6) : '';
      while (smsCode === emailCode) smsCode = digits(6);
      // Reserve the challenge during delivery so a concurrent key reset can
      // invalidate it. A failed resend must not destroy the previous code.
      const record: Pending = {
        key,
        resetFor: purpose === 'reset' ? JSON.stringify(account) : undefined,
        attempts: 0,
        expires: now + 600000,
      };
      pending.set(challenge, record);
      try {
        await deliver({ app, purpose, challenge, ...contact, emailCode, smsCode });
      } catch (error) {
        pending.delete(challenge);
        throw error;
      }
      if (!pending.has(challenge)) throw new AuthError(401);
      record.proof = digest(challenge + emailCode + smsCode);
      for (const [id, other] of pending) if (id !== challenge && other.key === key) pending.delete(id);
      return { challenge, local: !release };
    },
    verify(app: App, data: Data, purpose: Purpose) {
      const { account, contact, key } = context(app, data, purpose);
      const id = field(data.challenge, /^[\w-]{43}$/);
      const record = pending.get(id);
      if (!record?.proof || record.expires <= clock() || record.key !== key) throw new AuthError(401);
      if (++record.attempts >= 5) pending.delete(id);
      const email = field(data.emailCode, /^\d{6}$/),
        sms = !contact.phone ? '' : field(data.smsCode, /^\d{6}$/);
      if (!timingSafeEqual(digest(id + email + sms), record.proof)) throw new AuthError(401);
      pending.delete(id);
      return { contact, target: account };
    },
  };
}
