import express from 'express';
import { randomUUID } from 'node:crypto';
import { rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore, sealToken } from './store.js';
import { createSessions } from './session.js';
import { createWorker } from './worker.js';
import { getAuthorizedChannel, oauthRequest, YouTubeError } from './youtube.js';
import { receiveVideo, InputError } from './uploads.js';

export async function createApp(config) {
  const { db, media } = openStore(config);
  const sessions = createSessions(config);
  const worker = await createWorker(db, media, config);
  void worker.kick();
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    if (!config.password && !/^(localhost|127\.0\.0\.1|\[::1\])(?::[0-9]+)?$/i.test(req.get('Host') || '')) {
      return res.status(403).send('Hôte non autorisé.');
    }
    res.set({
      'Content-Security-Policy': "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; img-src 'self' blob:; media-src 'self' blob:",
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (config.secure) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.use(['/api', '/auth'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD'].includes(req.method)) return next();
    if (req.get('X-AutoPoost') !== '1' || (req.get('Origin') && req.get('Origin') !== config.origin)) {
      return res.status(403).json({ error: 'Origine ou requête non autorisée.' });
    }
    next();
  });
  const json = express.json({ limit: '4kb' });
  app.post('/api/login', json, sessions.login);
  app.post('/api/logout', sessions.logout);
  app.use('/api', (req, res, next) => {
    req.session = sessions.get(req);
    if (!req.session) return res.status(401).json({ error: 'Connectez-vous pour accéder à AutoPoost.' });
    next();
  });

  app.get('/api/config', (_req, res) => res.json({
    demo: config.demo, maxMegabytes: config.maxMegabytes, loginRequired: Boolean(config.password),
  }));
  app.get('/api/channels', (_req, res) => {
    res.json(db.prepare('SELECT id, name, handle, initials FROM channels WHERE connected = 1 ORDER BY name COLLATE NOCASE').all());
  });

  app.post('/api/channels/connect', (req, res) => {
    if (config.demo) return res.status(409).json({ error: 'La connexion Google est disponible en mode YouTube.' });
    const { state, verifier, url } = oauthRequest(config.google);
    db.prepare('DELETE FROM oauth_states WHERE expires < ?').run(Date.now());
    db.prepare('INSERT INTO oauth_states VALUES (?, ?, ?, ?)').run(state, req.session.id, verifier, Date.now() + 600_000);
    res.json({ url });
  });

  app.get('/auth/google/callback', async (req, res) => {
    const redirect = (key, message) => res.redirect('/?' + new URLSearchParams({ [key]: message }) + '#channels');
    const session = sessions.get(req);
    if (!session || config.demo || typeof req.query.state !== 'string') return redirect('oauthError', 'Connexion Google expirée.');
    const authorization = db.prepare('DELETE FROM oauth_states WHERE state = ? AND session_id = ? RETURNING verifier, expires')
      .get(req.query.state, session.id);
    if (!authorization || authorization.expires < Date.now()) return redirect('oauthError', 'Connexion Google expirée.');
    if (typeof req.query.code !== 'string') return redirect('oauthError', 'La connexion Google a été annulée.');
    try {
      const channel = await getAuthorizedChannel(config.google, req.query.code, authorization.verifier);
      const previous = db.prepare('SELECT token FROM channels WHERE id = ?').get(channel.id);
      const credential = channel.refreshToken ? sealToken(channel.refreshToken, config.tokenKey, channel.id) : previous?.token;
      if (!credential) return redirect('oauthError', 'Google n’a pas fourni d’accès durable. Retirez AutoPoost de vos applications Google autorisées, puis réessayez.');
      db.prepare(`
        INSERT INTO channels(id, name, handle, initials, token) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET name = excluded.name, handle = excluded.handle,
        initials = excluded.initials, token = excluded.token, connected = 1
      `).run(channel.id, channel.name, channel.handle, channel.initials, credential);
      return redirect('oauthSuccess', 'Chaîne associée : ' + channel.name);
    } catch (error) {
      return redirect('oauthError', error instanceof YouTubeError ? error.message : 'Échec de la connexion à Google.');
    }
  });

  app.delete('/api/channels/:id', (req, res) => {
    if (config.demo) return res.status(409).json({ error: 'Les chaînes de démonstration sont fournies avec ce mode.' });
    if (db.prepare("SELECT 1 FROM targets WHERE channel_id = ? AND state IN ('queued', 'uploading') LIMIT 1").get(req.params.id)) {
      return res.status(409).json({ error: 'Attendez la fin du transfert sur cette chaîne.' });
    }
    db.prepare('UPDATE channels SET connected = 0, token = NULL WHERE id = ?').run(req.params.id);
    res.sendStatus(204);
  });

  app.get('/api/jobs', (_req, res) => {
    const jobs = db.prepare('SELECT id, title, filename, privacy, created_at FROM jobs ORDER BY created_at DESC LIMIT 100').all();
    const results = db.prepare('SELECT name, state, video_id, error FROM targets WHERE job_id = ? ORDER BY name COLLATE NOCASE');
    res.json(jobs.map((job) => ({ ...job, targets: results.all(job.id) })));
  });

  let receiving = 0;
  app.post('/api/jobs', async (req, res) => {
    const pending = () => db.prepare("SELECT COUNT(DISTINCT job_id) AS size FROM targets WHERE state IN ('queued', 'uploading')").get().size;
    if (receiving >= 2 || pending() >= 5) {
      return res.status(429).json({ error: 'La file de publication est pleine. Réessayez quand un transfert sera terminé.' });
    }
    receiving += 1;
    const upload = join(media, randomUUID() + '.part');
    let finalPath;
    try {
      const draft = await receiveVideo(req, upload, config);
      if (pending() >= 5) throw new InputError('La file de publication est pleine. Réessayez dans quelques instants.');
      const id = randomUUID();
      finalPath = join(media, id + '.video');
      await rename(upload, finalPath);
      db.exec('BEGIN');
      try {
        const channel = db.prepare('SELECT name FROM channels WHERE connected = 1 AND id = ?');
        const connect = db.prepare('INSERT INTO targets(job_id, channel_id, name) VALUES (?, ?, ?)');
        db.prepare('INSERT INTO jobs VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, new Date().toISOString(), draft.title, draft.description, draft.privacy,
            draft.madeForKids, draft.filename, draft.mime, draft.bytes);
        for (const channelId of draft.channelIds) {
          const found = channel.get(channelId);
          if (!found) throw new InputError('Une chaîne sélectionnée n’est plus connectée.');
          connect.run(id, channelId, found.name);
        }
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
      finalPath = undefined;
      void worker.kick();
      res.status(202).json({ id });
    } catch (error) {
      if (error instanceof InputError) res.status(400).json({ error: error.message });
      else throw error;
    } finally {
      receiving -= 1;
      for (const path of [upload, finalPath].filter(Boolean)) {
        await rm(path, { force: true }).catch((error) => console.error('Nettoyage du téléversement', error.code));
      }
    }
  });

  const assets = (path) => fileURLToPath(new URL('../' + path, import.meta.url));
  app.use('/assets/icons', express.static(assets('node_modules/@phosphor-icons/web/src/regular'), { index: false }));
  app.use('/assets/inter', express.static(assets('node_modules/@fontsource-variable/inter'), { index: false }));
  app.use('/assets/manrope', express.static(assets('node_modules/@fontsource-variable/manrope'), { index: false }));
  app.use(express.static(assets('public')));
  app.use((error, _req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.status >= 400 && error.status < 500) return res.status(error.status).json({ error: 'Requête invalide ou trop volumineuse.' });
    console.error('Erreur serveur', error.code || error.name);
    res.status(500).json({ error: 'Le serveur a rencontré une erreur. Réessayez dans quelques instants.' });
  });
  return { app, db, worker };
}
