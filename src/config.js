import { createHash, randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

export function readConfig(env = process.env) {
  const demo = env.AUTOPOOST_MODE !== 'youtube';
  if (env.AUTOPOOST_MODE && !['demo', 'youtube'].includes(env.AUTOPOOST_MODE)) {
    throw new Error('AUTOPOOST_MODE doit être demo ou youtube.');
  }
  const port = Number(env.PORT || 3000);
  const host = env.HOST || '127.0.0.1';
  const url = new URL(env.APP_URL || ('http://localhost:' + port));
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('APP_URL doit contenir uniquement l’origine publique ou locale.');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!loopback && (url.protocol !== 'https:' || !env.APP_PASSWORD)) {
    throw new Error('Une instance publique nécessite APP_URL en HTTPS et APP_PASSWORD.');
  }
  if (!env.APP_PASSWORD && !['127.0.0.1', '::1'].includes(host)) {
    throw new Error('Pour une écoute hors boucle locale, configurez APP_PASSWORD.');
  }
  if (env.APP_PASSWORD && env.APP_PASSWORD.length < 16) {
    throw new Error('APP_PASSWORD doit contenir au moins 16 caractères.');
  }
  const secret = env.APP_SECRET ? Buffer.from(env.APP_SECRET, 'base64url') : null;
  if ((env.APP_SECRET && secret.length !== 32) || (!demo && !secret)) {
    throw new Error('APP_SECRET doit être une clé aléatoire de 32 octets encodée en base64url.');
  }
  if (!demo && (!env.APP_PASSWORD || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET)) {
    throw new Error('Le mode YouTube requiert APP_PASSWORD, GOOGLE_CLIENT_ID et GOOGLE_CLIENT_SECRET.');
  }
  const maxMegabytes = Number(env.MAX_VIDEO_MB || 2048);
  if (!Number.isInteger(maxMegabytes) || maxMegabytes < 1 || maxMegabytes > 20000) {
    throw new Error('MAX_VIDEO_MB doit être un entier de 1 à 20000.');
  }
  const key = secret || randomBytes(32);
  return {
    demo, port, host, origin: url.origin, secure: url.protocol === 'https:', maxMegabytes,
    maxBytes: maxMegabytes * 1024 * 1024,
    directory: resolve(env.DATA_DIR || './data', demo ? 'demo' : 'youtube'),
    password: env.APP_PASSWORD || null,
    sessionKey: createHash('sha256').update('session').update(key).digest(),
    tokenKey: createHash('sha256').update('tokens').update(key).digest(),
    google: {
      clientId: env.GOOGLE_CLIENT_ID,
      clientSecret: env.GOOGLE_CLIENT_SECRET,
      redirectUri: new URL('/auth/google/callback', url).href,
    },
  };
}
