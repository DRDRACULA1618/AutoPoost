const byId = (id) => document.getElementById(id);
const pages = {
  publish: 'Publication',
  channels: 'Chaînes YouTube',
  history: 'Historique',
};
const states = {
  queued: ['En attente', ''],
  uploading: ['Transfert en cours', ''],
  published: ['Reçue par YouTube', 'done'],
  simulated: ['Simulation terminée', 'done'],
  failed: ['Échec', 'issue'],
  interrupted: ['À vérifier', 'issue'],
};
const visibilities = { private: 'Privée', unlisted: 'Non répertoriée', public: 'Publique' };
const formats = /\.(mp4|m4v|mov|webm|avi|mkv|wmv|mpg|mpeg)$/i;
const dateFormat = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'medium', timeStyle: 'short' });
const numberFormat = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });

let config;
let file;
let current;
let channels = [];
let selected = new Set();
let initializedChannels = false;
let uploading = false;
let connecting = false;
let polling;

function make(tag, className, value) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (value !== undefined) node.textContent = value;
  return node;
}

function icon(name) {
  const node = make('i', 'ph ph-' + name);
  node.setAttribute('aria-hidden', 'true');
  return node;
}

function showMessage(node, message, error = false) {
  node.hidden = !message;
  node.textContent = message;
  node.dataset.error = String(error);
}

function notice(message, error) {
  showMessage(byId('notice'), message, error);
}

async function api(path, options = {}) {
  const res = await fetch('/api' + path, {
    ...options,
    headers: { 'X-AutoPoost': '1', ...options.headers },
  });
  if (res.status === 204) return null;
  const data = await res.json();
  if (!res.ok) {
    const error = new Error(data.error || 'Requête impossible.');
    error.status = res.status;
    throw error;
  }
  return data;
}

function channelLabel(channel, index) {
  const avatar = make('span', 'channel-avatar' + (index % 2 ? ' alternate' : ''), channel.initials);
  avatar.setAttribute('aria-hidden', 'true');
  const text = make('span', 'channel-text');
  text.append(make('strong', null, channel.name));
  if (channel.handle) text.append(make('small', null, channel.handle));
  return [avatar, text];
}

function updateSelection() {
  const count = selected.size;
  byId('selection-count').textContent = count + (count === 1 ? ' chaîne sélectionnée' : ' chaînes sélectionnées');
  byId('publish-button').disabled = uploading || !count;
}

function renderChannels() {
  const list = byId('channel-list');
  const options = byId('channel-options');
  list.replaceChildren();
  options.replaceChildren();
  byId('nav-count').textContent = channels.length;
  byId('nav-count').hidden = !channels.length;

  if (!channels.length) {
    options.append(make('p', 'empty', 'Associez votre première chaîne YouTube pour pouvoir la sélectionner.'));
    list.append(make('p', 'empty', 'Aucune chaîne associée pour le moment.'));
  }
  channels.forEach((channel, index) => {
    const label = make('label', 'channel-option');
    const check = make('input');
    check.type = 'checkbox';
    check.checked = selected.has(channel.id);
    check.addEventListener('change', () => {
      if (check.checked) {
        if (selected.size >= 10) {
          check.checked = false;
          showMessage(byId('publish-error'), 'Sélectionnez au plus 10 chaînes par publication.', true);
          return;
        }
        selected.add(channel.id);
      } else selected.delete(channel.id);
      showMessage(byId('publish-error'), '');
      updateSelection();
    });
    label.append(...channelLabel(channel, index), check);
    options.append(label);

    const row = make('div', 'channel-list-row');
    row.append(...channelLabel(channel, index));
    if (config.demo) {
      row.append(make('span', 'status', 'Démo'));
    } else {
      const button = make('button', 'button quiet', 'Dissocier');
      button.type = 'button';
      button.setAttribute('aria-label', 'Dissocier ' + channel.name);
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await api('/channels/' + encodeURIComponent(channel.id), { method: 'DELETE' });
          await loadChannels();
          notice('Chaîne dissociée : ' + channel.name);
        } catch (error) {
          notice(error.message, true);
          button.disabled = false;
        }
      });
      row.append(button);
    }
    list.append(row);
  });
  updateSelection();
}

async function loadChannels() {
  channels = await api('/channels');
  if (!initializedChannels && config.demo) selected = new Set(channels.map(({ id }) => id));
  initializedChannels = true;
  const available = new Set(channels.map(({ id }) => id));
  selected = new Set([...selected].filter((id) => available.has(id)));
  renderChannels();
}

function formatSize(bytes) {
  return bytes >= 1024 * 1024
    ? numberFormat.format(bytes / (1024 * 1024)) + ' Mo'
    : numberFormat.format(bytes / 1024) + ' Ko';
}

function chooseFile(chosen) {
  byId('video').value = '';
  file = null;
  byId('upload-label').hidden = false;
  byId('file-row').hidden = true;
  showMessage(byId('publish-error'), '');
  if (!chosen) return;
  if (!formats.test(chosen.name) || !chosen.size) {
    showMessage(byId('publish-error'), 'Choisissez une vidéo non vide dans un format pris en charge.', true);
    return;
  }
  if (chosen.size > config.maxMegabytes * 1024 * 1024) {
    showMessage(byId('publish-error'), 'La vidéo dépasse la limite de ' + config.maxMegabytes + ' Mo.', true);
    return;
  }
  file = chosen;
  byId('file-name').textContent = file.name;
  byId('file-size').textContent = formatSize(file.size);
  byId('upload-label').hidden = true;
  byId('file-row').hidden = false;
}

function upload(form) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/jobs');
    xhr.setRequestHeader('X-AutoPoost', '1');
    xhr.responseType = 'json';
    xhr.upload.addEventListener('progress', (event) => {
      if (!event.lengthComputable) return;
      const percent = Math.round(event.loaded / event.total * 100);
      byId('progress').value = percent;
      byId('progress-label').textContent = percent < 100 ? 'Import de la vidéo : ' + percent + ' %' : 'Validation du fichier…';
    });
    xhr.addEventListener('load', () => {
      if (xhr.status === 202) resolve(xhr.response);
      else reject(new Error(xhr.response?.error || 'Le serveur n’a pas accepté le fichier (HTTP ' + xhr.status + ').'));
    });
    xhr.addEventListener('error', () => reject(new Error('Connexion interrompue. Consultez l’historique avant de réessayer.')));
    xhr.send(form);
  });
}

function renderHistory(jobs) {
  const list = byId('history-list');
  list.replaceChildren();
  if (!jobs.length) {
    const empty = make('div', 'card empty');
    const link = make('a', 'button primary', 'Nouvelle publication');
    link.href = '#publish';
    empty.append(make('p', null, 'Vos publications apparaîtront ici après votre premier envoi.'), link);
    list.append(empty);
    return;
  }
  for (const job of jobs) {
    const panel = make('article', 'card');
    const header = make('div', 'history-heading');
    const details = make('div');
    details.append(
      make('h2', null, job.title),
      make('p', null, dateFormat.format(new Date(job.created_at)) + ' · ' + visibilities[job.privacy] + ' · ' + job.filename),
    );
    header.append(details);
    panel.append(header);
    for (const target of job.targets) {
      const row = make('div', 'target-row');
      const targetDetails = make('div');
      targetDetails.append(make('strong', null, target.name));
      if (target.error) targetDetails.append(make('p', null, target.error));
      if (target.video_id) {
        const link = make('a', null, 'Ouvrir dans YouTube Studio');
        link.href = 'https://studio.youtube.com/video/' + encodeURIComponent(target.video_id) + '/edit';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.setAttribute('aria-label', 'Ouvrir dans YouTube Studio — ' + target.name);
        targetDetails.append(link);
      }
      const [label, tone] = states[target.state] || ['En attente', ''];
      row.append(targetDetails, make('span', 'status ' + tone, label));
      panel.append(row);
    }
    list.append(panel);
  }
}

async function refreshHistory() {
  clearTimeout(polling);
  try {
    const jobs = await api('/jobs');
    if (current !== 'history') return;
    renderHistory(jobs);
    if (jobs.some((job) => job.targets.some((target) => ['queued', 'uploading'].includes(target.state)))) {
      polling = setTimeout(refreshHistory, 1800);
    }
  } catch (error) {
    if (current === 'history') notice(error.message, true);
  }
}

function route() {
  const requested = location.hash.slice(1);
  current = Object.hasOwn(pages, requested) ? requested : 'publish';
  for (const key of Object.keys(pages)) byId(key).hidden = key !== current;
  for (const link of document.querySelectorAll('[data-page]')) {
    if (link.dataset.page === current) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  byId('breadcrumb').textContent = pages[current];
  if (current === 'history') void refreshHistory();
  else clearTimeout(polling);
}

async function start() {
  try {
    config = await api('/config');
    const mode = byId('mode');
    mode.textContent = config.demo ? 'Mode démo' : 'Mode YouTube';
    mode.classList.toggle('live', !config.demo);
    byId('logout').hidden = !config.loginRequired;
    byId('file-help').textContent = 'MP4, MOV, WebM et autres formats · ' + numberFormat.format(config.maxMegabytes) + ' Mo maximum';
    byId('tip-text').textContent = config.demo
      ? 'Les chaînes affichées sont fictives. Les envois sont simulés sans publication sur YouTube.'
      : 'Une fois la vidéo reçue, YouTube la traite séparément sur chaque chaîne. Suivez les transferts dans l’historique.';
    byId('channel-help').textContent = config.demo
      ? 'Ces chaînes fictives servent à tester le parcours de publication.'
      : 'Connectez-vous avec Google et choisissez la chaîne à associer. Répétez pour chaque chaîne.';
    byId('publish-button').querySelector('span').textContent = config.demo ? 'Simuler la publication' : 'Publier la vidéo';
    await loadChannels();
    byId('login').hidden = true;
    byId('shell').hidden = false;
    byId('loading').hidden = true;
    route();
    const params = new URLSearchParams(location.search);
    if (params.has('oauthError') || params.has('oauthSuccess')) {
      notice(params.get('oauthError') || params.get('oauthSuccess'), params.has('oauthError'));
      history.replaceState(null, '', '/' + location.hash);
    }
  } catch (error) {
    byId('shell').hidden = true;
    if (error.status === 401) {
      byId('loading').hidden = true;
      byId('login').hidden = false;
      byId('password').focus();
    } else {
      byId('loading').hidden = false;
      byId('loading').textContent = 'AutoPoost est indisponible. Rechargez la page pour réessayer.';
    }
  }
}

byId('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  showMessage(byId('login-error'), '');
  try {
    await api('/login', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: byId('password').value }),
    });
    byId('password').value = '';
    await start();
  } catch (error) {
    showMessage(byId('login-error'), error.message, true);
  } finally {
    button.disabled = false;
  }
});

byId('logout').addEventListener('click', async () => {
  try {
    await api('/logout', { method: 'POST' });
    location.reload();
  } catch (error) {
    notice(error.message, true);
  }
});

byId('connect-channel').addEventListener('click', async () => {
  if (connecting) return;
  if (config.demo) {
    notice('Activez le mode YouTube sur l’instance avec un client OAuth Google pour associer une vraie chaîne.');
    return;
  }
  connecting = true;
  byId('connect-channel').disabled = true;
  try {
    const { url } = await api('/channels/connect', { method: 'POST' });
    location.assign(url);
  } catch (error) {
    connecting = false;
    byId('connect-channel').disabled = false;
    notice(error.message, true);
  }
});

byId('video').addEventListener('change', (event) => { if (!uploading) chooseFile(event.target.files[0]); });
byId('remove-file').addEventListener('click', () => {
  if (uploading) return;
  chooseFile(null);
  byId('video').focus();
});
const dropzone = byId('dropzone');
dropzone.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (!uploading) dropzone.classList.add('dragging');
});
dropzone.addEventListener('dragleave', (event) => {
  if (!dropzone.contains(event.relatedTarget)) dropzone.classList.remove('dragging');
});
dropzone.addEventListener('drop', (event) => {
  event.preventDefault();
  dropzone.classList.remove('dragging');
  if (!uploading && event.dataTransfer.files.length) chooseFile(event.dataTransfer.files[0]);
});

const title = byId('title');
function titleCount() {
  byId('title-count').textContent = Array.from(title.value).length + ' / 100';
}
title.addEventListener('input', titleCount);
byId('compose').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (uploading) return;
  if (!file) {
    showMessage(byId('publish-error'), 'Ajoutez une vidéo avant de continuer.', true);
    byId('video').focus();
    return;
  }
  const form = new FormData(event.target);
  form.set('channels', JSON.stringify([...selected]));
  form.set('video', file);
  uploading = true;
  byId('progress').value = 0;
  byId('progress-label').textContent = 'Import de la vidéo…';
  byId('progress-wrap').hidden = false;
  showMessage(byId('publish-error'), '');
  updateSelection();
  try {
    await upload(form);
    event.target.reset();
    chooseFile(null);
    renderChannels();
    titleCount();
    notice(config.demo ? 'Vidéo ajoutée à la file de simulation.' : 'Vidéo reçue. Suivez sa publication dans l’historique.');
    location.hash = 'history';
  } catch (error) {
    showMessage(byId('publish-error'), error.message, true);
  } finally {
    uploading = false;
    byId('progress-wrap').hidden = true;
    updateSelection();
  }
});
window.addEventListener('hashchange', route);
void start();
