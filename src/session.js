import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const cookie = 'autopoost_session';
const maxAge = 12 * 60 * 60;
const noPasswordSession = { id: 'local-demo' };

function equal(a, b) {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
}

export function createSessions(config) {
  const sign = (value) => createHmac('sha256', config.sessionKey).update(value).digest('base64url');
  const options = { httpOnly: true, sameSite: 'lax', secure: config.secure, path: '/' };
  let failures = 0;
  let resetAt = 0;

  return {
    get(req) {
      if (!config.password) return noPasswordSession;
      const value = req.headers.cookie?.split(';').map((entry) => entry.trim())
        .find((entry) => entry.startsWith(cookie + '='))?.slice(cookie.length + 1);
      if (!value || !/^[a-f0-9-]+\.[0-9]+\.[A-Za-z0-9_-]+$/.test(value)) return null;
      const [id, expires, signature] = value.split('.');
      return Number(expires) > Date.now() && equal(signature, sign(id + '.' + expires)) ? { id } : null;
    },

    login(req, res) {
      if (!config.password) return res.sendStatus(204);
      const now = Date.now();
      if (resetAt <= now) {
        failures = 0;
        resetAt = now + 5 * 60 * 1000;
      }
      if (failures >= 10) return res.status(429).json({ error: 'Trop de tentatives. Réessayez dans quelques minutes.' });
      if (typeof req.body?.password !== 'string' || !equal(req.body.password, config.password)) {
        failures += 1;
        return res.status(401).json({ error: 'Mot de passe incorrect.' });
      }
      failures = 0;
      const value = randomUUID() + '.' + (now + maxAge * 1000);
      res.cookie(cookie, value + '.' + sign(value), { ...options, maxAge: maxAge * 1000 });
      return res.sendStatus(204);
    },

    logout(_req, res) {
      res.clearCookie(cookie, options);
      return res.sendStatus(204);
    },
  };
}
