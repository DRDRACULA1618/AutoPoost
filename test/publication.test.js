import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config.js';
import { sealToken, openToken } from '../src/store.js';
import { uploadVideo } from '../src/youtube.js';

async function temporary(t) {
  const path = await mkdtemp(join(tmpdir(), 'autopoost-test-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

async function serve(t, config) {
  const { app, db, worker } = await createApp(config);
  const server = createServer(app);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await worker.kick();
    db.close();
  });
  return 'http://127.0.0.1:' + server.address().port;
}

function video(targets) {
  const form = new FormData();
  form.set('title', 'Une vidéo, deux chaînes');
  form.set('description', 'Description commune');
  form.set('privacy', 'private');
  form.set('audience', 'no');
  form.set('channels', JSON.stringify(targets));
  form.set('video', new Blob(['example'], { type: 'video/mp4' }), 'exemple.mp4');
  return form;
}

test('imports once, fans out to both selected channels and deletes the saved video when finished', async (t) => {
  const config = readConfig({ DATA_DIR: await temporary(t) });
  const base = await serve(t, config);
  const channels = await fetch(base + '/api/channels').then((res) => res.json());
  assert.equal(channels.length, 2);
  const headers = { 'X-AutoPoost': '1' };
  const rejected = await fetch(base + '/api/jobs', { method: 'POST', headers, body: video([channels[0].id, 'unknown']) });
  assert.equal(rejected.status, 400);
  assert.deepEqual(await fetch(base + '/api/jobs').then((res) => res.json()), []);

  const response = await fetch(base + '/api/jobs', {
    method: 'POST', headers, body: video(channels.map(({ id }) => id)),
  });
  assert.equal(response.status, 202);
  const { id } = await response.json();
  const media = join(config.directory, 'uploads');
  assert.deepEqual(await readdir(media), [id + '.video']);
  let jobs;
  for (let tries = 0; tries < 40; tries += 1) {
    jobs = await fetch(base + '/api/jobs').then((res) => res.json());
    if (jobs[0]?.targets.every(({ state }) => state === 'simulated') && !(await readdir(media)).length) break;
    await delay(50);
  }
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].id, id);
  assert.deepEqual(jobs[0].targets.map(({ name, state }) => [name, state]), [
    ['Atelier Créatif', 'simulated'], ['Studio Horizon', 'simulated'],
  ]);
  assert.deepEqual(await readdir(media), []);
});

test('protects YouTube channels and authorization with login and single-use OAuth state', async (t) => {
  const password = 'a-test-password-longer-than-16';
  const config = readConfig({
    DATA_DIR: await temporary(t), AUTOPOOST_MODE: 'youtube', APP_PASSWORD: password,
    APP_SECRET: randomBytes(32).toString('base64url'), GOOGLE_CLIENT_ID: 'sample-id', GOOGLE_CLIENT_SECRET: 'sample-secret',
  });
  const base = await serve(t, config);
  const connect = base + '/api/channels/connect';
  const csrf = { 'X-AutoPoost': '1' };
  assert.equal((await fetch(connect, { method: 'POST', headers: csrf })).status, 401);
  const login = await fetch(base + '/api/login', {
    method: 'POST', body: JSON.stringify({ password }), headers: { ...csrf, 'Content-Type': 'application/json' },
  });
  assert.equal(login.status, 204);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(connect, { method: 'POST', headers: { Cookie: cookie, ...csrf, Origin: 'https://other.example' } })).status, 403);
  const { url } = await fetch(connect, { method: 'POST', headers: { Cookie: cookie, ...csrf } }).then((res) => res.json());
  const google = new URL(url);
  assert.equal(google.origin, 'https://accounts.google.com');
  assert.equal(google.searchParams.get('code_challenge_method'), 'S256');
  const callback = base + '/auth/google/callback?state=' + google.searchParams.get('state') + '&error=access_denied';
  const options = { redirect: 'manual', headers: { Cookie: cookie } };
  const result = await fetch(callback, options);
  const again = await fetch(callback, options);
  assert.match(result.headers.get('location'), /annul/);
  assert.match(again.headers.get('location'), /expir/);
  const sealed = sealToken('refresh-token-only-for-A', config.tokenKey, 'channel-a');
  assert.equal(openToken(sealed, config.tokenKey, 'channel-a'), 'refresh-token-only-for-A');
  assert.throws(() => openToken(sealed, config.tokenKey, 'channel-b'));
});

test('resumable upload uses the selected channel credential and verifies completion after a dropped connection', async (t) => {
  const path = join(await temporary(t), 'video');
  await writeFile(path, 'abcdefgh');
  const seen = [];
  const send = async (url, options) => {
    seen.push([String(url), options]);
    switch (seen.length) {
      case 1: return Response.json({ access_token: 'channel-specific-access' });
      case 2: return new Response(null, { headers: { Location: 'https://www.googleapis.com/upload/target' } });
      case 3: return new Response(null, { status: 308, headers: { Range: 'bytes=0-3' } });
      case 4: throw new Error('Connection closed after final bytes');
      case 5: return Response.json({ id: 'vAbcd-123_p' });
      default: throw new Error('Unexpected upload request');
    }
  };
  const id = await uploadVideo({ clientId: 'client', clientSecret: 'secret' }, 'refresh-for-channel', {
    title: 'Titre', description: 'Description', privacy: 'unlisted', made_for_kids: 0,
    mime: 'video/mp4', bytes: 8,
  }, path, send);
  assert.equal(id, 'vAbcd-123_p');
  assert.equal(seen[0][1].body.get('refresh_token'), 'refresh-for-channel');
  assert.equal(seen[1][1].headers.Authorization, 'Bearer channel-specific-access');
  assert.deepEqual(JSON.parse(seen[1][1].body).status, { privacyStatus: 'unlisted', selfDeclaredMadeForKids: false });
  assert.equal(seen[3][1].headers['Content-Range'], 'bytes 4-7/8');
  assert.equal(seen[3][1].body.toString(), 'efgh');
  assert.equal(seen[4][1].headers['Content-Range'], 'bytes */8');
});
