import { createHash, randomBytes } from 'node:crypto';
import { open } from 'node:fs/promises';

const tokenEndpoint = 'https://oauth2.googleapis.com/token';
const api = 'https://www.googleapis.com';
const chunkSize = 8 * 1024 * 1024;
const scopes = ['youtube.readonly', 'youtube.upload'].map((name) => 'https://www.googleapis.com/auth/' + name);
const videoIdPattern = /^[A-Za-z0-9_-]{11}$/;

export class YouTubeError extends Error {}
export class UploadUncertain extends YouTubeError {}

export function oauthRequest(config) {
  const state = randomBytes(32).toString('base64url');
  const verifier = randomBytes(48).toString('base64url');
  const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search = new URLSearchParams({
    client_id: config.clientId, redirect_uri: config.redirectUri, response_type: 'code',
    scope: scopes.join(' '), access_type: 'offline', prompt: 'consent select_account',
    state, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  });
  return { state, verifier, url: url.href };
}

async function request(url, options = {}) {
  return fetch(url, { ...options, signal: AbortSignal.timeout(90_000), redirect: 'manual' });
}

function googleError(status, reason) {
  if (status === 401 || reason === 'invalid_grant') {
    return 'Autorisation Google expirée ou révoquée. Associez à nouveau cette chaîne.';
  }
  if (reason === 'quotaExceeded' || reason === 'dailyLimitExceeded') {
    return 'Quota YouTube atteint. Vérifiez le quota du projet Google Cloud.';
  }
  if (reason === 'uploadLimitExceeded') return 'La chaîne a atteint sa limite de téléversement YouTube.';
  if (status === 403) return 'YouTube a refusé cette opération. Vérifiez les droits de la chaîne et du projet Google.';
  if (status === 429 || status >= 500) return 'YouTube est temporairement indisponible. Réessayez plus tard.';
  return 'YouTube a refusé la demande (HTTP ' + status + ').';
}

async function rejected(res) {
  const body = await res.json().catch(() => ({}));
  return new YouTubeError(googleError(res.status, body.error?.errors?.[0]?.reason || body.error));
}

async function token(config, params, send = request) {
  const response = await send(tokenEndpoint, {
    method: 'POST',
    body: new URLSearchParams({ client_id: config.clientId, client_secret: config.clientSecret, ...params }),
  });
  if (!response.ok) throw await rejected(response);
  const result = await response.json();
  if (typeof result.access_token !== 'string') throw new YouTubeError('Google a renvoyé une autorisation incomplète.');
  return result;
}

export async function getAuthorizedChannel(config, code, verifier) {
  const credentials = await token(config, {
    grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: config.redirectUri,
  });
  if (credentials.scope && scopes.some((scope) => !credentials.scope.split(' ').includes(scope))) {
    throw new YouTubeError('Accordez les autorisations de lecture de la chaîne et de téléversement YouTube.');
  }
  const response = await request(api + '/youtube/v3/channels?part=snippet&mine=true&maxResults=50', {
    headers: { Authorization: 'Bearer ' + credentials.access_token },
  });
  if (!response.ok) throw await rejected(response);
  const result = await response.json();
  const items = result.items || [];
  if (items.length !== 1 || result.nextPageToken) {
    throw new YouTubeError('Sélectionnez une identité YouTube associée à une seule chaîne. Ouvrez ou créez cette chaîne sur YouTube si nécessaire.');
  }
  const { id, snippet } = items[0];
  if (typeof id !== 'string' || typeof snippet?.title !== 'string') {
    throw new YouTubeError('Impossible d’identifier la chaîne YouTube.');
  }
  return {
    id, name: snippet.title, handle: snippet.customUrl || '',
    initials: snippet.title.trim().split(/\s+/).slice(0, 2).map((word) => Array.from(word)[0] || '').join('').toUpperCase() || 'YT',
    refreshToken: credentials.refresh_token,
  };
}

function nextOffset(response, total) {
  const range = response.headers.get('range');
  const match = range && /^bytes=0-(\d+)$/.exec(range);
  const offset = match ? Number(match[1]) + 1 : 0;
  if ((range && !match) || !Number.isSafeInteger(offset) || offset < 0 || offset >= total) {
    throw new UploadUncertain('YouTube n’a pas confirmé combien d’octets ont été reçus.');
  }
  return offset;
}

async function parseVideo(res) {
  const record = await res.json().catch(() => null);
  if (!videoIdPattern.test(record?.id || '')) {
    throw new UploadUncertain('YouTube a reçu la vidéo sans renvoyer d’identifiant exploitable.');
  }
  return record.id;
}

async function sendChunks(send, location, bearer, file, total, mime) {
  let offset = 0;
  let stalled = 0;
  while (offset < total) {
    const size = Math.min(chunkSize, total - offset);
    const bytes = Buffer.allocUnsafe(size);
    let read = 0;
    while (read < size) {
      const { bytesRead } = await file.read(bytes, read, size - read, offset + read);
      if (!bytesRead) throw new UploadUncertain('Le fichier vidéo est incomplet.');
      read += bytesRead;
    }
    const end = offset + size - 1;
    let res = await send(location, {
      method: 'PUT',
      headers: {
        ...bearer, 'Content-Type': mime, 'Content-Length': String(size),
        'Content-Range': 'bytes ' + offset + '-' + end + '/' + total,
      },
      body: bytes,
    }).catch(() => null);
    if (!res || res.status === 429 || res.status >= 500) {
      await res?.body?.cancel();
      res = await send(location, {
        method: 'PUT',
        headers: { ...bearer, 'Content-Length': '0', 'Content-Range': 'bytes */' + total },
      }).catch(() => null);
      if (!res || (res.status !== 308 && !res.ok)) {
        await res?.body?.cancel();
        throw new UploadUncertain('La connexion a été interrompue pendant le transfert. Vérifiez YouTube Studio avant de renvoyer.');
      }
    }
    if (res.ok) return parseVideo(res);
    if (res.status !== 308) throw await rejected(res);
    const next = nextOffset(res, total);
    await res.body?.cancel();
    if (next < offset || next > end + 1 || (next === offset && ++stalled >= 3)) {
      throw new UploadUncertain('Le transfert n’a plus progressé. Vérifiez YouTube Studio avant de renvoyer.');
    }
    if (next > offset) stalled = 0;
    offset = next;
  }
  throw new UploadUncertain('YouTube n’a pas confirmé la fin du transfert.');
}

export async function uploadVideo(config, refreshToken, job, filepath, send = request) {
  const credentials = await token(config, { grant_type: 'refresh_token', refresh_token: refreshToken }, send);
  const bearer = { Authorization: 'Bearer ' + credentials.access_token };
  const started = await send(api + '/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      ...bearer, 'Content-Type': 'application/json',
      'X-Upload-Content-Length': String(job.bytes), 'X-Upload-Content-Type': job.mime,
    },
    body: JSON.stringify({
      snippet: { title: job.title, description: job.description, categoryId: '22' },
      status: { privacyStatus: job.privacy, selfDeclaredMadeForKids: Boolean(job.made_for_kids) },
    }),
  });
  if (!started.ok) throw await rejected(started);
  const location = started.headers.get('location');
  await started.body?.cancel();
  let target;
  try {
    target = new URL(location);
  } catch {
    throw new YouTubeError('YouTube n’a pas fourni de session de téléversement valide.');
  }
  if (target.origin !== api && target.origin !== 'https://youtube.googleapis.com') {
    throw new YouTubeError('YouTube n’a pas fourni une destination de téléversement reconnue.');
  }
  const file = await open(filepath, 'r');
  try {
    return await sendChunks(send, target, bearer, file, job.bytes, job.mime);
  } finally {
    await file.close();
  }
}
