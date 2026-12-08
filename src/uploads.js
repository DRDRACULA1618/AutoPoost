import Busboy from 'busboy';
import { createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

const supported = new Map([
  ['mp4', 'video/mp4'], ['m4v', 'video/mp4'], ['mov', 'video/quicktime'],
  ['webm', 'video/webm'], ['avi', 'video/x-msvideo'], ['mkv', 'video/x-matroska'],
  ['wmv', 'video/x-ms-wmv'], ['mpg', 'video/mpeg'], ['mpeg', 'video/mpeg'],
]);

export class InputError extends Error {}

export async function receiveVideo(req, path, config) {
  let parser;
  try {
    parser = Busboy({
      headers: req.headers,
      limits: { files: 1, fileSize: config.maxBytes + 1, fields: 5, fieldSize: 8192, parts: 7 },
    });
  } catch {
    throw new InputError('Envoyez une vidéo depuis le formulaire de publication.');
  }
  const fields = Object.create(null);
  let video, writing, invalid;
  parser.on('filesLimit', () => { invalid = 'Une seule vidéo peut être envoyée à la fois.'; });
  parser.on('fieldsLimit', () => { invalid = 'Le formulaire contient trop de champs.'; });
  parser.on('partsLimit', () => { invalid = 'Le formulaire contient trop de parties.'; });
  parser.on('field', (name, value, info) => {
    if (Object.hasOwn(fields, name) || info.valueTruncated) invalid = 'Les informations de publication sont invalides ou trop longues.';
    fields[name] = value;
  });
  parser.on('file', (name, stream, info) => {
    const extension = info.filename?.split('.').pop()?.toLowerCase();
    const mime = supported.get(extension);
    if (name !== 'video' || !mime) {
      invalid = 'Choisissez une vidéo dans un format pris en charge (MP4, MOV, WebM, AVI, MKV, WMV ou MPEG).';
      stream.resume();
      return;
    }
    video = { filename: Array.from(info.filename).slice(0, 200).join(''), mime, bytes: 0 };
    stream.on('data', (chunk) => { video.bytes += chunk.length; });
    stream.on('limit', () => { invalid = 'La vidéo dépasse ' + config.maxMegabytes + ' Mo.'; });
    writing = pipeline(stream, createWriteStream(path, { flags: 'wx', mode: 0o600 })).then(
      () => null,
      (error) => error,
    );
  });
  try {
    await pipeline(req, parser);
  } finally {
    const error = await writing;
    if (error) throw error;
  }
  if (invalid) throw new InputError(invalid);
  if (!video?.bytes) throw new InputError('Choisissez une vidéo non vide.');
  const title = fields.title?.trim();
  const description = fields.description?.trim() || '';
  if (!title || Array.from(title).length > 100 || /[<>]/.test(title)) {
    throw new InputError('Le titre doit contenir de 1 à 100 caractères, sans chevrons.');
  }
  if (Buffer.byteLength(description) > 5000 || /[<>]/.test(description)) {
    throw new InputError('La description doit contenir au plus 5 000 octets, sans chevrons.');
  }
  if (!['private', 'unlisted', 'public'].includes(fields.privacy)) throw new InputError('Choisissez une visibilité.');
  if (!['yes', 'no'].includes(fields.audience)) throw new InputError('Indiquez si la vidéo est destinée aux enfants.');
  let channelIds;
  try {
    channelIds = JSON.parse(fields.channels);
  } catch {
    throw new InputError('Sélectionnez au moins une chaîne.');
  }
  if (!Array.isArray(channelIds) || !channelIds.length || channelIds.length > 10 ||
      channelIds.some((id) => typeof id !== 'string' || id.length > 100) ||
      new Set(channelIds).size !== channelIds.length) {
    throw new InputError('Sélectionnez entre 1 et 10 chaînes différentes.');
  }
  return { ...video, title, description, privacy: fields.privacy, madeForKids: Number(fields.audience === 'yes'), channelIds };
}
