import { ALERTS_API } from './alerts.ts';

/**
 * Webcams des Arcs : la liste vient de la page officielle (lue par le Worker), les images et les directs
 * sont affichés depuis leurs hébergeurs (Trinum, YouTube), comme sur le site de la station.
 */

interface Webcam {
  name: string;
  locality?: string;
  image: string;
  page: string;
  youtubeId?: string;
}

const OFFICIAL_URL = 'https://www.lesarcs.com/fr/livecams-et-webcams';
/** Les images fixes sont rafraîchies par l'hébergeur toutes les quelques minutes : on force un rechargement toutes les 10 min. */
const REFRESH_MS = 10 * 60 * 1000;
/** Nombre de webcams affichées avant « Voir plus ». */
const VISIBLE_COUNT = 4;

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function freshImage(url: string): string {
  const stamp = Math.floor(Date.now() / REFRESH_MS);
  return `${url}${url.includes('?') ? '&' : '?'}t=${stamp}`;
}

function sourceLink(url: string, text: string): HTMLAnchorElement {
  const link = el('a', undefined, text);
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener';
  return link;
}

function openCam(cam: Webcam, opener: HTMLElement): void {
  const dialog = el('dialog', 'radar-dialog webcam-dialog');
  dialog.setAttribute('aria-label', cam.name);
  const bar = el('div', 'radar-dialog-bar');
  const close = el('button', 'radar-close', '✕');
  close.type = 'button';
  close.setAttribute('aria-label', 'Fermer la webcam');
  bar.append(el('h2', undefined, cam.locality ? `${cam.name} · ${cam.locality}` : cam.name), close);

  const body = el('div', 'webcam-body');
  if (cam.youtubeId) {
    const frame = el('iframe', 'webcam-video');
    const params = new URLSearchParams({ autoplay: '1', mute: '1', playsinline: '1', rel: '0' });
    frame.src = `https://www.youtube-nocookie.com/embed/${encodeURIComponent(cam.youtubeId)}?${params.toString()}`;
    frame.title = cam.name;
    frame.allow = 'autoplay; fullscreen; picture-in-picture';
    frame.allowFullscreen = true;
    frame.referrerPolicy = 'strict-origin-when-cross-origin';
    body.append(frame);
  } else {
    // Les panoramas sont très larges : on garde la hauteur et on fait défiler horizontalement.
    const scroller = el('div', 'webcam-scroller');
    const img = el('img', 'webcam-full');
    img.src = freshImage(cam.image);
    img.alt = cam.name;
    img.referrerPolicy = 'no-referrer';
    img.addEventListener('load', () => {
      scroller.scrollLeft = (scroller.scrollWidth - scroller.clientWidth) / 2;
    });
    scroller.append(img);
    body.append(scroller);
  }
  const caption = el('p', 'metric-sub webcam-caption');
  caption.append(
    cam.youtubeId ? 'Direct vidéo. ' : 'Image rafraîchie toutes les quelques minutes. ',
    sourceLink(cam.page, 'Voir sur lesarcs.com'),
  );
  body.append(caption);
  dialog.append(bar, body);
  document.body.append(dialog);
  document.documentElement.classList.add('modal-open');
  if (typeof dialog.showModal === 'function') dialog.showModal();
  else dialog.setAttribute('open', '');

  let closed = false;
  const cleanup = (): void => {
    if (closed) return;
    closed = true;
    if (dialog.open && typeof dialog.close === 'function') dialog.close();
    dialog.remove(); // arrête aussi la vidéo
    document.documentElement.classList.remove('modal-open');
    opener.focus();
  };
  close.addEventListener('click', cleanup);
  dialog.addEventListener('close', cleanup);
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) cleanup();
  });
}

function renderCams(container: HTMLElement, cams: Webcam[]): void {
  const grid = el('div', 'webcam-grid');
  const extra: HTMLElement[] = [];
  for (const cam of cams) {
    const card = el('button', 'webcam-card');
    card.type = 'button';
    card.setAttribute('aria-label', `Ouvrir la webcam ${cam.name}`);
    const img = el('img', 'webcam-thumb');
    img.src = cam.youtubeId ? cam.image : freshImage(cam.image);
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    const label = el('span', 'webcam-label');
    label.append(el('strong', undefined, cam.name));
    if (cam.locality) label.append(el('span', undefined, cam.locality));
    card.append(img, label);
    if (cam.youtubeId) card.append(el('span', 'webcam-live', '● Direct'));
    card.addEventListener('click', () => openCam(cam, card));
    if (grid.childElementCount >= VISIBLE_COUNT) {
      card.hidden = true;
      extra.push(card);
    }
    grid.append(card);
  }
  const parts: HTMLElement[] = [el('h2', undefined, 'Webcams'), grid];
  if (extra.length > 0) {
    const more = el('button', 'webcam-more');
    more.type = 'button';
    const update = (open: boolean): void => {
      for (const card of extra) card.hidden = !open;
      more.textContent = open ? 'Voir moins' : `Voir les ${extra.length} autres webcams`;
      more.setAttribute('aria-expanded', String(open));
    };
    more.addEventListener('click', () => update(more.getAttribute('aria-expanded') !== 'true'));
    update(false);
    parts.push(more);
  }
  const source = el('p', 'metric-sub');
  source.append('Webcams de la station : ', sourceLink(OFFICIAL_URL, 'lesarcs.com'), '.');
  container.replaceChildren(...parts, source);
}

/** Monte la section des webcams dans `container` (déjà dans la page). Ne lève jamais d'erreur. */
export function mountWebcams(container: HTMLElement): void {
  container.replaceChildren(el('h2', undefined, 'Webcams'), el('p', 'status', 'Chargement…'));
  fetch(`${ALERTS_API}/lesarcs/webcams`)
    .then(async (res) => {
      if (!res.ok) throw new Error(`Le service a répondu ${res.status}.`);
      const json = (await res.json()) as { webcams?: Webcam[] };
      const cams = (json.webcams ?? []).filter((c) => typeof c.image === 'string' && c.image.startsWith('https://'));
      if (cams.length === 0) throw new Error('Aucune webcam.');
      renderCams(container, cams);
    })
    .catch(() => {
      const p = el('p', 'metric-sub');
      p.append('Webcams indisponibles pour le moment. Voir le ', sourceLink(OFFICIAL_URL, 'site des Arcs'), '.');
      container.replaceChildren(el('h2', undefined, 'Webcams'), p);
    });
}
