import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
  verifyRegistrationResponse,
  verifyAuthenticationResponse,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from '@simplewebauthn/server';
import { AuthError, field, randomId, type Data } from './identity-codes';
import { walletSession } from './wallet-session';

type Pending = { challenge: string; session?: string; origin: string; expires: number; handle?: string };
type Ticket = { expires: number; origin: string; body: Data };
export function passkeys(release: boolean, request: (body: Data) => Promise<any>) {
  const pending = new Map<string, Pending>(),
    tickets = new Map<string, Ticket>();
  return {
    async action(data: Data, origin: string, cookies: string) {
      const rpID = new URL(origin).hostname;
      if (rpID === '127.0.0.1') throw new AuthError(400);
      const { action } = data;
      const enroll = action === 'enroll-options' || action === 'enroll' || action === 'remove';
      let session: string | undefined;
      if (enroll) {
        session = release ? walletSession(cookies, data.session) : field(data.session, /^[a-f0-9]{64}$/);
        if (!session) throw new AuthError(401);
      }
      if (action === 'remove') return request({ op: 'remove', session });
      const now = Date.now();
      if (action === 'enroll-options' || action === 'passkey-options') {
        for (const map of [pending, tickets])
          for (const [id, item] of map) if (item.expires <= now) map.delete(id);
        if (pending.size >= 256) throw new AuthError(429);
        const challenge = randomId();
        const keys = enroll ? (await request({ op: 'list', session })).keys : [];
        const handle = enroll ? (keys[0]?.handle ?? randomId()) : undefined;
        const options = enroll
          ? await generateRegistrationOptions({
              rpID,
              rpName: 'Cobrario Wallet',
              userName: 'Cobrario Wallet · ' + handle.slice(-6),
              userID: Buffer.from(handle, 'base64url'),
              excludeCredentials: keys.map(({ id }: { id: string }) => ({ id })),
              attestationType: 'none',
              authenticatorSelection: {
                authenticatorAttachment: 'platform',
                residentKey: 'required',
                userVerification: 'required',
              },
            })
          : await generateAuthenticationOptions({
              rpID,
              userVerification: 'required',
              allowCredentials: [],
            });
        pending.set(challenge, {
          origin,
          session,
          handle,
          expires: now + 120000,
          challenge: options.challenge,
        });
        return { options, challenge };
      }
      if (action !== 'passkey' && action !== 'enroll') throw new AuthError(400);
      const id = field(data.challenge, /^[\w-]{43}$/);
      const item = pending.get(id);
      pending.delete(id);
      if (!item || item.expires <= now || item.origin !== origin || item.session !== session)
        throw new AuthError(401);
      const params = {
        expectedChallenge: item.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: true,
      };
      try {
        if (enroll) {
          const response = data.credential as RegistrationResponseJSON;
          const result = await verifyRegistrationResponse({ ...params, response });
          if (!result.verified) throw new AuthError(401);
          const key = result.registrationInfo.credential;
          return await request({
            op: 'add',
            session,
            id: key.id,
            public: Buffer.from(key.publicKey).toString('base64url'),
            counter: key.counter,
            handle: item.handle,
          });
        }
        const response = data.credential as AuthenticationResponseJSON;
        const key = await request({ op: 'get', id: field(response.id, /^[\w-]{1,2048}$/) });
        if (response.response.userHandle !== key.handle) throw new AuthError(401);
        const result = await verifyAuthenticationResponse({
          ...params,
          response,
          credential: {
            id: response.id,
            publicKey: Buffer.from(key.public, 'base64url'),
            counter: key.counter,
          },
        });
        if (!result.verified) throw new AuthError(401);
        const ticket = randomId();
        tickets.set(ticket, {
          origin,
          expires: Date.now() + 30000,
          body: {
            op: 'login',
            id: response.id,
            public: key.public,
            previous: key.counter,
            counter: result.authenticationInfo.newCounter,
          },
        });
        return { ticket };
      } catch (error) {
        throw error instanceof AuthError ? error : new AuthError(401);
      }
    },
    redeem(data: Data, origin: string) {
      const ticket = field(data.ticket, /^[\w-]{43}$/);
      const item = tickets.get(ticket);
      tickets.delete(ticket);
      if (!item || item.expires <= Date.now() || item.origin !== origin) throw new AuthError(401);
      return item.body;
    },
  };
}
