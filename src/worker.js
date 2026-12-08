import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { openToken } from './store.js';
import { uploadVideo, UploadUncertain, YouTubeError } from './youtube.js';

const interrupted = 'Le serveur a redémarré pendant le transfert. Vérifiez YouTube Studio avant de renvoyer cette vidéo.';

export async function createWorker(db, media, config) {
  const activeJobs = db.prepare("SELECT DISTINCT job_id FROM targets WHERE state IN ('queued', 'uploading')");
  db.prepare("UPDATE targets SET state = 'interrupted', error = ? WHERE state = 'uploading'").run(interrupted);
  const retained = new Set(activeJobs.all().map(({ job_id }) => job_id + '.video'));
  await Promise.all((await readdir(media))
    .filter((name) => /^[a-f0-9-]{36}\.(video|part)$/.test(name) && !retained.has(name))
    .map((name) => rm(join(media, name), { force: true })));

  const next = db.prepare("SELECT j.* FROM jobs j JOIN targets t ON j.id = t.job_id WHERE t.state = 'queued' ORDER BY j.created_at LIMIT 1");
  const targets = db.prepare(`
    SELECT t.channel_id, c.token FROM targets t JOIN channels c ON c.id = t.channel_id
    WHERE t.job_id = ? AND t.state = 'queued' ORDER BY t.channel_id
  `);
  const start = db.prepare("UPDATE targets SET state = 'uploading' WHERE job_id = ? AND channel_id = ?");
  const finish = db.prepare('UPDATE targets SET state = ?, video_id = ?, error = ? WHERE job_id = ? AND channel_id = ?');

  async function processTarget(job, target, file) {
    start.run(job.id, target.channel_id);
    try {
      let id = null;
      if (config.demo) {
        await delay(650);
      } else {
        const token = openToken(target.token, config.tokenKey, target.channel_id);
        id = await uploadVideo(config.google, token, job, file);
      }
      finish.run(config.demo ? 'simulated' : 'published', id, null, job.id, target.channel_id);
    } catch (error) {
      const state = error instanceof UploadUncertain ? 'interrupted' : 'failed';
      const message = error instanceof YouTubeError
        ? error.message
        : 'Le transfert a échoué. Vérifiez la connexion de la chaîne et la disponibilité de YouTube.';
      finish.run(state, null, message, job.id, target.channel_id);
      if (!(error instanceof YouTubeError)) console.error('Échec de transfert', job.id, target.channel_id, error.code || error.name);
    }
  }

  let processing;
  function kick() {
    if (processing) return processing;
    processing = Promise.resolve().then(async () => {
      let job;
      while ((job = next.get())) {
        const file = join(media, job.id + '.video');
        const waiting = targets.all(job.id);
        await Promise.all(waiting.map((target) => processTarget(job, target, file)));
        await rm(file, { force: true }).catch((error) => console.error('Nettoyage vidéo', job.id, error.code));
      }
    }).catch((error) => console.error('Traitement de la file interrompu', error.code || error.name))
      .finally(() => { processing = null; });
    return processing;
  }
  return { kick };
}
