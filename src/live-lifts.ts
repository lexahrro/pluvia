import { ALERTS_API } from './alerts.ts';
import type { Position } from './location.ts';
import { formatDeviceTime } from './time.ts';

/**
 * Remontées et pistes en direct, pour Les Arcs uniquement : le Worker lit la page officielle de la station
 * (lecture non officielle) et la renvoie en JSON. Affiché seulement quand le lieu est sur le domaine.
 */

type Status = 'open' | 'forecast' | 'closed';

interface LiveItem {
  kind: 'lift' | 'trail';
  name: string;
  type: string;
  status: Status;
  opens?: string;
  closes?: string;
  message?: string;
}

interface LiveSector {
  name: string;
  items: LiveItem[];
}

interface LiveReport {
  source: string;
  fetchedAt: number;
  sectors: LiveSector[];
}

/** Centre approximatif du domaine Les Arcs / Peisey-Vallandry et rayon dans lequel on affiche la section. */
const LES_ARCS = { lat: 45.575, lon: 6.8 };
const RADIUS_KM = 10;
const OFFICIAL_URL = 'https://www.lesarcs.com/fr/guide-pratique-les-arcs/domaines-et-remontees-mecaniques';
const FILTER_KEY = 'pluvia:lifts:open-only';

const STATUS_LABELS: Record<Status, string> = {
  open: 'Ouvert',
  forecast: 'Ouverture prévue',
  closed: 'Fermé',
};

const TRAIL_LABELS: Record<string, string> = {
  green: 'Verte',
  blue: 'Bleue',
  red: 'Rouge',
  black: 'Noire',
  fun: 'Espace ludique',
  other: 'Piste',
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const x =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(x));
}

export function isLesArcs(position: Position): boolean {
  return distanceKm(position, LES_ARCS) <= RADIUS_KM;
}

function count(items: LiveItem[]): string {
  return `${items.filter((i) => i.status === 'open').length}/${items.length}`;
}

function renderItem(item: LiveItem): HTMLElement {
  const li = el('li', `live-item live-${item.status}`);
  const dot = el('span', item.kind === 'trail' ? `live-dot trail-${item.type}` : 'live-dot');
  const main = el('div', 'live-main');
  main.append(el('span', 'live-name', item.name));
  const details = [item.kind === 'lift' ? item.type : TRAIL_LABELS[item.type] ?? 'Piste'];
  if (item.opens && item.closes) details.push(`${item.opens} – ${item.closes}`);
  main.append(el('span', 'live-sub', details.join(' · ')));
  if (item.message) main.append(el('span', 'live-message', item.message));
  li.append(dot, main, el('span', 'live-status', STATUS_LABELS[item.status]));
  return li;
}

function renderList(items: LiveItem[], openOnly: boolean): HTMLElement {
  const shown = openOnly ? items.filter((i) => i.status !== 'closed') : items;
  if (shown.length === 0) return el('p', 'metric-sub', 'Rien d’ouvert pour le moment.');
  const list = el('ul', 'live-list');
  for (const item of shown) list.append(renderItem(item));
  return list;
}

function renderReport(container: HTMLElement, report: LiveReport): void {
  let openOnly = true;
  try {
    openOnly = localStorage.getItem(FILTER_KEY) !== 'false';
  } catch {
    // stockage indisponible : filtre par défaut
  }

  const all = report.sectors.flatMap((s) => s.items);
  const lifts = all.filter((i) => i.kind === 'lift');
  const trails = all.filter((i) => i.kind === 'trail' && i.type !== 'fun');

  const kpis = el('div', 'metrics');
  for (const [title, items] of [
    ['Remontées ouvertes', lifts],
    ['Pistes ouvertes', trails],
  ] as const) {
    const box = el('div', 'metric');
    box.append(el('p', 'metric-title', title), el('p', 'metric-value', count(items)));
    kpis.append(box);
  }

  const filter = el('label', 'live-filter');
  const checkbox = el('input');
  checkbox.type = 'checkbox';
  checkbox.checked = openOnly;
  filter.append(checkbox, ' Ouvertes et prévues seulement');

  const body = el('div');
  const draw = (): void => {
    body.replaceChildren();
    for (const sector of report.sectors) {
      const sectorLifts = sector.items.filter((i) => i.kind === 'lift');
      const sectorTrails = sector.items.filter((i) => i.kind === 'trail');
      const details = el('details', 'live-sector');
      const summary = el('summary');
      const label =
        sectorLifts.length > 0
          ? `${sector.name} · remontées ${count(sectorLifts)} · pistes ${count(sectorTrails)}`
          : `${sector.name} · ${count(sectorTrails)}`;
      summary.textContent = label;
      details.append(summary);
      if (sectorLifts.length > 0) {
        details.append(el('h4', undefined, 'Remontées'), renderList(sectorLifts, checkbox.checked));
      }
      if (sectorTrails.length > 0) {
        details.append(el('h4', undefined, sectorLifts.length > 0 ? 'Pistes' : 'Activités'), renderList(sectorTrails, checkbox.checked));
      }
      body.append(details);
    }
  };
  checkbox.addEventListener('change', () => {
    try {
      localStorage.setItem(FILTER_KEY, String(checkbox.checked));
    } catch {
      // on s'en passe
    }
    draw();
  });
  draw();

  const source = el('p', 'metric-sub');
  const link = el('a', undefined, 'lesarcs.com');
  link.href = OFFICIAL_URL;
  link.target = '_blank';
  link.rel = 'noopener';
  source.append(`Source : `, link, ` (lecture non officielle), relevé à ${formatDeviceTime(new Date(report.fetchedAt))}.`);

  container.replaceChildren(el('h2', undefined, 'Remontées et pistes en direct'), kpis, filter, body, source);
}

/** Monte la section dans `container` (déjà dans la page). Ne lève jamais d'erreur. */
export function mountLiveLifts(container: HTMLElement): void {
  container.replaceChildren(el('h2', undefined, 'Remontées et pistes en direct'), el('p', 'status', 'Chargement…'));
  fetch(`${ALERTS_API}/lesarcs`)
    .then(async (res) => {
      if (!res.ok) throw new Error(`Le service a répondu ${res.status}.`);
      const report = (await res.json()) as LiveReport;
      if (!Array.isArray(report.sectors) || report.sectors.length === 0) throw new Error('Aucune donnée.');
      renderReport(container, report);
    })
    .catch(() => {
      const link = el('a', undefined, 'site des Arcs');
      link.href = OFFICIAL_URL;
      link.target = '_blank';
      link.rel = 'noopener';
      const p = el('p', 'metric-sub');
      p.append('État des remontées indisponible pour le moment. Voir le ', link, '.');
      container.replaceChildren(el('h2', undefined, 'Remontées et pistes en direct'), p);
    });
}
