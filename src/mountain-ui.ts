import { describeWeather } from './conditions.ts';
import type { Position } from './location.ts';
import {
  fetchElevation,
  fetchMountain,
  hourAt,
  HOUR_MS,
  loadSettings,
  saveSettings,
  snowBetween,
  SNOW_LINE_OFFSET_M,
} from './mountain.ts';
import type { LevelHour, MountainForecast, MountainSettings } from './mountain.ts';
import { detectSkiArea } from './ski-area.ts';
import { isLesArcs, mountLiveLifts } from './live-lifts.ts';
import { mountWebcams } from './webcams.ts';
import { mountSnowMap } from './snow-map.ts';
import type { SnowMapHandle } from './snow-map.ts';
import { dayDifference, formatDeviceTime, formatTime, formatWeekdayLong, localHour, setDisplayTimeZone } from './time.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const CM = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const CM1 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 0, maximumFractionDigits: 1 });
const METERS = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, String(value));
  return node;
}

/** « 12 cm », « 0,4 cm » (une décimale en dessous de 1 cm), « 0 cm ». */
function cm(value: number): string {
  if (value < 0.05) return '0 cm';
  return `${value < 1 ? CM1.format(value) : CM.format(value)} cm`;
}

function meters(value: number | null): string {
  return value === null ? '—' : `${METERS.format(Math.round(value / 50) * 50)} m`;
}

function degrees(value: number | null): string {
  return value === null ? '—' : `${Math.round(value)}°`;
}

function visibility(value: number | null): string {
  if (value === null) return '—';
  if (value < 1000) return `${Math.round(value / 50) * 50} m`;
  return value >= 10_000 ? '> 10 km' : `${Math.round(value / 1000)} km`;
}

function metric(title: string, value: string, sub?: string): HTMLElement {
  const box = el('div', 'metric');
  box.append(el('p', 'metric-title', title), el('p', 'metric-value', value));
  if (sub) box.append(el('p', 'metric-sub', sub));
  return box;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Bandeau : neige fraîche, neige à venir, hauteur au sol, iso 0 °C. */
function renderSummary(f: MountainForecast, now: number): HTMLElement {
  const section = el('section', 'conditions');
  section.append(el('h2', undefined, 'Neige'));
  const grid = el('div', 'metrics');
  const top = f.top;
  const base = f.base;
  const day = 24 * HOUR_MS;
  const current = hourAt(top, now);
  const freezing = current?.freezingLevel ?? null;

  grid.append(
    metric('Tombée (sommet)', cm(snowBetween(top, now - day, now)), `48 h : ${cm(snowBetween(top, now - 2 * day, now))}`),
    metric(
      'À venir 24 h',
      cm(snowBetween(top, now, now + day)),
      `sommet · pied : ${cm(snowBetween(base, now, now + day))}`,
    ),
    metric(
      'À venir 48 h',
      cm(snowBetween(top, now, now + 2 * day)),
      `sommet · pied : ${cm(snowBetween(base, now, now + 2 * day))}`,
    ),
    metric(
      'À venir 7 jours',
      cm(snowBetween(top, now, now + 7 * day)),
      `sommet · pied : ${cm(snowBetween(base, now, now + 7 * day))}`,
    ),
    metric(
      'Neige au sol',
      current?.snowDepth == null ? '—' : cm(current.snowDepth),
      'estimation du modèle',
    ),
    metric(
      'Iso 0 °C',
      meters(freezing),
      freezing === null ? undefined : `pluie-neige ≈ ${meters(Math.max(0, freezing - SNOW_LINE_OFFSET_M))}`,
    ),
  );
  section.append(grid);
  return section;
}

/** Conditions actuelles, pied et sommet côte à côte. */
function renderLevels(f: MountainForecast, now: number): HTMLElement {
  const section = el('section', 'conditions');
  section.append(el('h2', undefined, 'En ce moment'));
  const columns = el('div', 'mountain-levels');
  const levels: [string, number, LevelHour[]][] = [
    ['Pied', f.settings.base, f.base],
    ['Sommet', f.settings.top, f.top],
  ];
  for (const [name, altitude, hours] of levels) {
    const h = hourAt(hours, now);
    const box = el('div', 'metric mountain-level');
    box.append(el('p', 'metric-title', `${name} · ${METERS.format(altitude)} m`));
    if (h) {
      const info = h.code === null ? null : describeWeather(h.code, h.isDay);
      box.append(
        el('p', 'metric-value', `${info ? `${info.emoji} ` : ''}${degrees(h.temperature)}`),
        el('p', 'metric-sub', `Ressenti ${degrees(h.feelsLike)}${info ? ` · ${info.label}` : ''}`),
        el('p', 'metric-sub', `Vent ${h.wind === null ? '—' : Math.round(h.wind)} km/h · rafales ${h.gust === null ? '—' : Math.round(h.gust)}`),
        el('p', 'metric-sub', `Visibilité ${visibility(h.visibility)}`),
      );
      if (h.gust !== null && h.gust >= GUST_CLOSE) {
        box.append(el('p', 'metric-sub ski-bad', 'Rafales fortes : remontées exposées à l’arrêt possible'));
      }
    } else {
      box.append(el('p', 'metric-sub', 'Pas de données.'));
    }
    columns.append(box);
  }
  section.append(columns);
  return section;
}

interface DayStats {
  min: number | null;
  max: number | null;
  snow: number;
  gust: number | null;
}

function dayStats(hours: LevelHour[], offset: number, now: Date): DayStats {
  // La neige d'une heure compte pour le jour où l'heure commence ; les températures pour l'instant donné.
  const temps = hours
    .filter((h) => dayDifference(new Date(h.time), now) === offset)
    .map((h) => h.temperature)
    .filter((t): t is number => t !== null);
  const gusts = hours
    .filter((h) => dayDifference(new Date(h.time), now) === offset)
    .map((h) => h.gust)
    .filter((g): g is number => g !== null);
  const snow = hours
    .filter((h) => dayDifference(new Date(h.time - HOUR_MS), now) === offset)
    .reduce((sum, h) => sum + h.snowfall, 0);
  return {
    min: temps.length ? Math.min(...temps) : null,
    max: temps.length ? Math.max(...temps) : null,
    snow,
    gust: gusts.length ? Math.max(...gusts) : null,
  };
}

/** Rafales au sommet (km/h) à partir desquelles les remontées exposées sont souvent ralenties ou fermées. */
const GUST_WARN = 40;
const GUST_CLOSE = 60;

function gustInfo(gust: number | null): { text: string; level: 'ok' | 'warn' | 'bad' } {
  if (gust === null) return { text: 'vent inconnu', level: 'ok' };
  const value = `rafales ${Math.round(gust)} km/h`;
  if (gust >= GUST_CLOSE) return { text: `${value} : risque de fermeture des remontées hautes`, level: 'bad' };
  if (gust >= GUST_WARN) return { text: `${value} : remontées exposées ralenties possibles`, level: 'warn' };
  return { text: value, level: 'ok' };
}

function visibilityInfo(meters: number | null): { text: string; level: 'ok' | 'warn' | 'bad' } {
  if (meters === null) return { text: 'visibilité inconnue', level: 'ok' };
  if (meters < 1000) return { text: 'brouillard ou jour blanc', level: 'bad' };
  if (meters < 5000) return { text: 'visibilité réduite', level: 'warn' };
  return { text: 'bonne visibilité', level: 'ok' };
}

function uvInfo(uv: number | null): string {
  if (uv === null) return 'UV inconnu';
  const value = Math.round(uv);
  if (value >= 8) return `UV ${value} : très fort`;
  if (value >= 6) return `UV ${value} : fort`;
  if (value >= 3) return `UV ${value} : modéré`;
  return `UV ${value} : faible`;
}

/** Heures dont le début tombe dans la plage [from, to[ (heures locales) du jour `offset`. */
function slotHours(hours: LevelHour[], offset: number, now: Date, from: number, to: number): LevelHour[] {
  return hours.filter((h) => {
    const start = new Date(h.time - HOUR_MS);
    const hour = localHour(start);
    return dayDifference(start, now) === offset && hour >= from && hour < to;
  });
}

function maxOf(values: (number | null | undefined)[]): number | null {
  const list = values.filter((v): v is number => typeof v === 'number');
  return list.length ? Math.max(...list) : null;
}

function minOf(values: (number | null | undefined)[]): number | null {
  const list = values.filter((v): v is number => typeof v === 'number');
  return list.length ? Math.min(...list) : null;
}

/**
 * Conditions pendant les heures de ski (9 h – 13 h et 13 h – 17 h) : vent au sommet (risque de fermeture
 * des remontées), visibilité au pied et au sommet, UV maximal au sommet.
 */
function renderSkiConditions(f: MountainForecast, nowDate: Date): HTMLElement {
  const section = el('section', 'conditions');
  section.append(el('h2', undefined, 'Conditions de ski (9 h – 17 h)'));
  const now = nowDate.getTime();
  const slots: [string, number, number][] = [
    ['Matin', 9, 13],
    ['Après-midi', 13, 17],
  ];
  for (let offset = 0; offset < 3; offset++) {
    const date = new Date(now + offset * 24 * HOUR_MS);
    const title = offset === 0 ? 'Aujourd’hui' : offset === 1 ? 'Demain' : capitalize(formatWeekdayLong(date));
    const card = el('div', 'ski-day');
    card.append(el('h3', undefined, title));
    let any = false;
    for (const [name, from, to] of slots) {
      const top = slotHours(f.top, offset, nowDate, from, to).filter((h) => h.time > now);
      const base = slotHours(f.base, offset, nowDate, from, to).filter((h) => h.time > now);
      if (top.length === 0) continue;
      any = true;
      const wind = gustInfo(maxOf(top.map((h) => h.gust)));
      const visTop = visibilityInfo(minOf(top.map((h) => h.visibility)));
      const visBase = visibilityInfo(minOf(base.map((h) => h.visibility)));
      const row = el('div', 'ski-slot');
      row.append(el('span', 'ski-slot-name', name));
      const lines = el('div', 'ski-slot-lines');
      lines.append(
        el('span', `ski-${wind.level}`, `Sommet : ${wind.text}`),
        el('span', `ski-${visTop.level}`, `Sommet : ${visTop.text}`),
        el('span', `ski-${visBase.level}`, `Pied : ${visBase.text}`),
      );
      row.append(lines);
      card.append(row);
    }
    if (!any) continue;
    const uv = maxOf(slotHours(f.top, offset, nowDate, 9, 17).map((h) => h.uv));
    card.append(el('p', 'metric-sub', `Sommet : ${uvInfo(uv)}`));
    section.append(card);
  }
  section.append(
    el(
      'p',
      'metric-sub',
      `Les remontées exposées ferment souvent au-delà de ${GUST_CLOSE} km/h de rafales (seuil variable selon la station). ` +
        'En altitude, l’UV augmente d’environ 10 % tous les 1 000 m et la neige fraîche en réfléchit jusqu’à 80 % : ' +
        'lunettes et crème solaire même par temps couvert.',
    ),
  );
  return section;
}

/** Aujourd'hui, demain et après-demain, au pied et au sommet. */
function renderDays(f: MountainForecast, now: Date): HTMLElement {
  const section = el('section', 'conditions');
  section.append(el('h2', undefined, 'Prochains jours'));
  const table = el('table', 'mountain-days');
  const head = el('tr');
  head.append(el('th'), el('th', undefined, `Pied ${METERS.format(f.settings.base)} m`), el('th', undefined, `Sommet ${METERS.format(f.settings.top)} m`));
  table.append(head);
  for (let offset = 0; offset < 3; offset++) {
    const date = new Date(now.getTime() + offset * 24 * HOUR_MS);
    const title = offset === 0 ? 'Aujourd’hui' : offset === 1 ? 'Demain' : capitalize(formatWeekdayLong(date));
    const row = el('tr');
    row.append(el('th', undefined, title));
    for (const hours of [f.base, f.top]) {
      const s = dayStats(hours, offset, now);
      const cell = el('td');
      cell.append(
        el('strong', undefined, `❄ ${cm(s.snow)}`),
        el('span', undefined, `${degrees(s.min)} / ${degrees(s.max)}`),
        el('span', undefined, `rafales ${s.gust === null ? '—' : Math.round(s.gust)} km/h`),
      );
      row.append(cell);
    }
    table.append(row);
  }
  section.append(table);
  return section;
}

/** 48 prochaines heures : neige au sommet (barres) et iso 0 °C (courbe), avec les altitudes du pied et du sommet. */
function renderChart(f: MountainForecast, now: number): HTMLElement {
  const W = 320;
  const H = 170;
  const left = 34;
  const right = 8;
  const top = 10;
  const bottom = 140;
  const hours = f.top.filter((h) => h.time > now && h.time <= now + 48 * HOUR_MS);
  const section = el('section', 'conditions');
  section.append(el('h2', undefined, 'Prochaines 48 heures'));
  if (hours.length === 0) return section;

  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart mountain-chart', role: 'img', 'aria-label': 'Chutes de neige et iso 0 °C' });
  const step = (W - left - right) / hours.length;
  const maxSnow = Math.max(2, ...hours.map((h) => h.snowfall));
  const freezings = hours.map((h) => h.freezingLevel).filter((v): v is number => v !== null);
  const maxAlt = Math.max(f.settings.top + 500, ...freezings) * 1.05;
  const y = (alt: number): number => bottom - (Math.max(0, alt) / maxAlt) * (bottom - top);

  // Repères d'altitude : pied et sommet.
  for (const [name, alt] of [['pied', f.settings.base], ['sommet', f.settings.top]] as const) {
    svg.append(
      svgEl('line', { x1: left, x2: W - right, y1: y(alt), y2: y(alt), class: 'mc-ref' }),
      Object.assign(svgEl('text', { x: left - 3, y: y(alt) + 3, class: 'mc-axis', 'text-anchor': 'end' }), {
        textContent: `${Math.round(alt / 100) / 10}k`,
      }),
      Object.assign(svgEl('text', { x: W - right - 2, y: y(alt) - 3, class: 'mc-axis', 'text-anchor': 'end' }), { textContent: name }),
    );
  }

  // Barres de neige (échelle propre, en bas du graphique).
  const barZone = 55;
  hours.forEach((h, i) => {
    if (h.snowfall < 0.05) return;
    const height = Math.max(2, (h.snowfall / maxSnow) * barZone);
    svg.append(svgEl('rect', { x: left + i * step + 0.5, y: bottom - height, width: Math.max(1, step - 1), height, class: 'mc-snow', rx: 1 }));
  });

  // Courbe de l'iso 0 °C.
  const points = hours
    .map((h, i) => (h.freezingLevel === null ? null : `${(left + (i + 0.5) * step).toFixed(1)},${y(h.freezingLevel).toFixed(1)}`))
    .filter((p): p is string => p !== null);
  if (points.length > 1) svg.append(svgEl('polyline', { points: points.join(' '), class: 'mc-freezing' }));

  // Axe du temps : un repère toutes les 6 h (heure locale du lieu).
  hours.forEach((h, i) => {
    const start = new Date(h.time - HOUR_MS);
    const hour = localHour(start);
    if (hour % 6 !== 0) return;
    const x = left + i * step;
    svg.append(svgEl('line', { x1: x, x2: x, y1: bottom, y2: bottom + 4, class: 'mc-tick' }));
    const label = hour === 0 ? capitalize(formatWeekdayLong(start)).slice(0, 3) : formatTime(start).replace(':00', ' h');
    svg.append(Object.assign(svgEl('text', { x, y: bottom + 15, class: 'mc-axis', 'text-anchor': 'middle' }), { textContent: label }));
  });

  section.append(
    svg,
    el('p', 'caption', `Barres : neige au sommet par heure (max ${CM1.format(maxSnow)} cm/h) · ligne : iso 0 °C`),
  );
  return section;
}

/** Réglage des altitudes du pied et du sommet des pistes. */
function renderSettingsForm(settings: MountainSettings, onSave: (s: MountainSettings) => void, onDetect: () => void): HTMLElement {
  const form = el('form', 'mountain-settings');
  const input = (labelText: string, value: number): HTMLInputElement => {
    const field = el('input');
    field.type = 'number';
    field.inputMode = 'numeric';
    field.min = '0';
    field.max = '5000';
    field.step = '10';
    field.value = String(Math.round(value));
    const label = el('label', undefined, labelText);
    label.append(field);
    form.append(label);
    return field;
  };
  const base = input('Pied des pistes (m)', settings.base);
  const top = input('Sommet (m)', settings.top);
  const submit = el('button', 'retry', 'Mettre à jour');
  submit.type = 'submit';
  form.append(submit);
  let note: string;
  if (settings.source === 'auto') {
    note = `Domaine détecté sur OpenStreetMap (${settings.lifts ?? '?'} remontées) : gare la plus basse et la plus haute. Modifie si besoin.`;
  } else if (settings.source === 'estimate') {
    note = 'Aucun domaine skiable trouvé à moins de 3 km : altitudes estimées. Indique celles de ta station.';
  } else {
    note = 'Altitudes saisies à la main.';
  }
  const noteEl = el('p', 'metric-sub', note);
  if (settings.source !== 'auto') {
    const detect = el('button', 'link-button', 'Détecter le domaine');
    detect.type = 'button';
    detect.addEventListener('click', onDetect);
    noteEl.append(' ', detect);
  }
  form.append(noteEl);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const b = Number(base.value);
    const t = Number(top.value);
    if (!Number.isFinite(b) || !Number.isFinite(t) || b < 0 || t > 5000 || t <= b) {
      top.setCustomValidity('Le sommet doit être plus haut que le pied.');
      top.reportValidity();
      return;
    }
    top.setCustomValidity('');
    onSave({ base: Math.round(b), top: Math.round(t), source: 'manual' });
  });
  return form;
}

export interface MountainView {
  destroy(): void;
}

/**
 * Remplit `pane` avec l'écran « Montagne » pour le lieu donné. `key` : identifiant du lieu,
 * pour mémoriser ses altitudes. Ne lève jamais d'erreur.
 */
export function renderMountain(pane: HTMLElement, position: Position, key: string, placeLabel: string, onRefresh: () => void): MountainView {
  let map: SnowMapHandle | undefined;
  let destroyed = false;
  let run = 0;

  /** Altitudes du domaine : détectées sur OpenStreetMap (et mémorisées), sinon estimées. */
  async function findSettings(): Promise<MountainSettings> {
    pane.replaceChildren(el('p', 'status', 'Recherche du domaine skiable…'));
    try {
      const area = await detectSkiArea(position.lat, position.lon);
      if (area) {
        const settings: MountainSettings = { base: area.base, top: area.top, source: 'auto', lifts: area.lifts };
        saveSettings(key, settings);
        return settings;
      }
    } catch {
      // OpenStreetMap indisponible : on estime, et on réessaiera au prochain affichage.
    }
    const ground = await fetchElevation(position.lat, position.lon);
    return { base: Math.round(ground / 10) * 10, top: Math.round((ground + 800) / 50) * 50, source: 'estimate' };
  }

  async function draw(forceDetect = false): Promise<void> {
    const token = ++run;
    map?.destroy();
    map = undefined;
    pane.replaceChildren(el('p', 'status', 'Chargement des prévisions montagne…'));

    let settings = forceDetect ? null : loadSettings(key);
    try {
      if (!settings) settings = await findSettings();
      if (destroyed || token !== run) return;
      pane.replaceChildren(el('p', 'status', 'Chargement des prévisions montagne…'));
      const { forecast, savedAt } = await fetchMountain(key, position.lat, position.lon, settings);
      if (destroyed || token !== run) return;
      setDisplayTimeZone(forecast.timezone);
      const nowDate = new Date();
      const now = nowDate.getTime();

      const header = el('section', 'mountain-head');
      header.append(el('h2', undefined, `Montagne · ${placeLabel}`));
      const form = renderSettingsForm(
        forecast.settings,
        (next) => {
          saveSettings(key, next);
          void draw();
        },
        () => void draw(true),
      );
      const mapSection = el('section', 'radar');
      mapSection.append(el('h2', undefined, 'Neige prévue autour de toi'));

      pane.replaceChildren(header, form);
      if (savedAt) {
        pane.append(el('p', 'offline', `Hors ligne : données reçues à ${formatDeviceTime(savedAt)}. Elles peuvent ne plus être à jour.`));
      }
      const live = isLesArcs(position) ? el('section', 'conditions live-lifts') : null;
      if (live) {
        const cams = el('section', 'conditions');
        pane.append(live, cams);
        mountLiveLifts(live);
        mountWebcams(cams);
      }
      pane.append(
        renderSummary(forecast, now),
        renderLevels(forecast, now),
        renderSkiConditions(forecast, nowDate),
        renderChart(forecast, now),
        renderDays(forecast, nowDate),
        mapSection,
      );
      const refresh = el('button', 'retry', 'Actualiser');
      refresh.addEventListener('click', onRefresh);
      pane.append(
        el('p', 'metric-sub', 'Neige au sol : valeur du modèle (case de plusieurs km), pas la mesure de la station. Limite pluie-neige estimée à 300 m sous l’iso 0 °C.'),
        refresh,
      );
      // La carte a besoin que son conteneur soit déjà dans la page.
      map = mountSnowMap(mapSection, position);
    } catch (err) {
      if (destroyed || token !== run) return;
      const isNetwork = (err as Error | undefined)?.name === 'TypeError';
      const message = isNetwork ? 'Vérifie ta connexion internet.' : err instanceof Error ? err.message : 'Erreur inconnue.';
      const retry = el('button', 'retry', 'Réessayer');
      retry.addEventListener('click', () => void draw());
      pane.replaceChildren(el('p', 'status error', `Impossible de charger les prévisions montagne. ${message}`), retry);
    }
  }

  void draw();
  return {
    destroy() {
      destroyed = true;
      map?.destroy();
    },
  };
}
