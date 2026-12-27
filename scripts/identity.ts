import { AuthError, twilioConfig, verification, type App, type Data } from './identity-codes';
import { passkeys } from './identity-keys';
import { socialLogins } from './identity-social';

export function identityGateway(port: number, token: string, release: boolean) {
  const emailOnly = release || process.env.POINT_EMAIL_ONLY === '1';
  const codes = verification(release, undefined, Date.now, emailOnly);
  const walletEnabled = codes.enabled && (!release || !!twilioConfig(process.env));
  const social = socialLogins(release);
  async function internal(action: string, body: Data) {
    const result = await fetch('http://127.0.0.1:' + port + '/v1/identity/' + action, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    });
    if (!result.ok) throw new AuthError(result.status);
    return result.json();
  }
  const keys = passkeys(release, (body) => internal('key', body));
  const legacy = !release && !codes.enabled;
  return {
    config: { verification: codes.enabled, legacy, ...social.enabled },
    callback: social.callback,
    async action(app: App, data: Data, origin: string, cookies: string) {
      switch (data.action) {
        case 'config':
          return app === 'pos'
            ? { ...this.config, emailOnly }
            : { ...this.config, verification: walletEnabled };
        case 'send':
          if (app === 'wallet' && !walletEnabled) throw new AuthError(503);
          return codes.send(app, data);
        case 'link':
        case 'reset': {
          const proof = codes.verify(app, data, data.action);
          return internal('contacts', {
            ...proof,
            action: data.action,
            secret: app === 'wallet' ? data.pin : data.password,
          });
        }
        case 'social':
          return social.start(app, data);
        default:
          if (app === 'wallet') return keys.action(data, origin, cookies);
      }
      throw new AuthError(400);
    },
    async login(app: App, data: Data, origin: string, register: boolean) {
      if (!register && data.request !== undefined) return internal('social', social.redeem(app, data));
      if (app === 'wallet' && data.ticket !== undefined)
        return internal('key', keys.redeem(data, origin));
      if (register || (app === 'wallet' && data.challenge !== undefined)) {
        if (legacy) return;
        if (!codes.enabled) throw new AuthError(503);
        if (app === 'pos' && emailOnly && (!data.business || typeof data.business !== 'object'))
          throw new AuthError(400);
        const proof = codes.verify(app, data, 'signup');
        const details =
          app === 'wallet'
            ? { name: data.name, phone: proof.contact.phone, pin: data.pin }
            : {
                ...proof.target,
                app: undefined,
                name: data.name,
                branchName: data.branchName,
                business: data.business,
                password: data.password,
              };
        return internal('signup', { app, contact: proof.contact, data: details });
      }
    },
  };
}
