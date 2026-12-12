import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { Position } from './location.ts';
import { sampleGrid, toDataUrl } from './nowcast.ts';
import { formatDayMonth, formatTime, formatWeekday } from './time.ts';

/**
 * Carte des chutes de neige prévues autour du lieu : cumul depuis maintenant, toutes les 3 heures
 * jusqu'à 48 h. Les prévisions Open-Meteo sont demandées sur une grille de points (une seule requête) ;
 * chaque point utilise l'altitude réelle du terrain, donc les sommets ressortent mieux que les vallées.
 * Prévision de modèle, pas de radar : les valeurs sont lissées sur plusieurs km.
 */

const GRID_N = 13;
const GRID_SPACING_KM = 8; // environ 100 km de côté
const STEP_HOURS = 3;
const HORIZON_HOURS = 48;
const IMAGE_SIZE = 256;
const KM_PER_DEGREE = 111.32;
const HOUR_MS = 60 * 60 * 1000;
const URL_BASE = 'https://api.open-meteo.com/v1/forecast';
const CACHE_KEY = 'pluvia:snowmap:v1';
const CACHE_MAX_AGE_MS = 30 * 60 * 1000;
const FRAME_DELAY_MS = 700;
const LAST_FRAME_DELAY_MS = 1800;

interface Grid {
  lat: number;
  lon: number;
  savedAt: number;
  /** Fins d'heure (ms) */
  times: number[];
  /** `snow[i][point]` : neige (cm) tombée pendant l'heure i, au point donné */
  snow: number[][];
}

function degrees(lat: number): { dLat: number; dLon: number } {
  const dLat = GRID_SPACING_KM / KM_PER_DEGREE;
  const dLon = GRID_SPACING_KM / (KM_PER_DEGREE * Math.max(Math.cos((lat * Math.PI) / 180), 0.05));
  return { dLat, dLon };
}

function gridPoints(lat: number, lon: number): { lat: number; lon: number }[] {
  const { dLat, dLon } = degrees(lat);
  const half = (GRID_N - 1) / 2;
  const points: { lat: number; lon: number }[] = [];
  for (let row = 0; row < GRID_N; row++) {
    for (let col = 0; col < GRID_N; col++) {
      points.push({ lat: lat + (half - row) * dLat, lon: lon + (col - half) * dLon });
    }
  }
  return points;
}

function gridBounds(lat: number, lon: number): [[number, number], [number, number]] {
  const { dLat, dLon } = degrees(lat);
  return [
    [lat - (GRID_N * dLat) / 2, lon - (GRID_N * dLon) / 2],
    [lat + (GRID_N * dLat) / 2, lon + (GRID_N * dLon) / 2],
  ];
}

async function fetchGrid(position: Position, nowMs: number): Promise<Grid> {
  try {
    const stored = JSON.parse(localStorage.getItem(CACHE_KEY) ?? 'null') as Grid | null;
    if (
      stored &&
      nowMs - stored.savedAt < CACHE_MAX_AGE_MS &&
      Math.abs(stored.lat - position.lat) < 0.02 &&
      Math.abs(stored.lon - position.lon) < 0.02
    ) {
      return stored;
    }
  } catch {
    // cache illisible : on redemande
  }

  const points = gridPoints(position.lat, position.lon);
  const params = new URLSearchParams({
    latitude: points.map((p) => p.lat.toFixed(3)).join(','),
    longitude: points.map((p) => p.lon.toFixed(3)).join(','),
    hourly: 'snowfall',
    forecast_days: '3',
    timeformat: 'unixtime',
    timezone: 'UTC',
  });
  const res = await fetch(`${URL_BASE}?${params.toString()}`);
  if (!res.ok) throw new Error(`Open-Meteo a répondu ${res.status}.`);
  const json = (await res.json()) as { hourly?: { time?: number[]; snowfall?: (number | null)[] } }[];
  if (!Array.isArray(json) || json.length !== points.length) throw new Error('Réponse Open-Meteo inattendue.');
  const times = json[0].hourly?.time;
  if (!Array.isArray(times)) throw new Error('Réponse Open-Meteo inattendue.');
  const grid: Grid = {
    lat: position.lat,
    lon: position.lon,
    savedAt: nowMs,
    times: times.map((t) => t * 1000),
    snow: times.map((_, i) => json.map((p) => p.hourly?.snowfall?.[i] ?? 0)),
  };
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(grid));
  } catch {
    // stockage plein : on s'en passe
  }
  return grid;
}

/** Couleurs selon le cumul de neige (cm) : du blanc bleuté au violet. [cm, r, g, b, alpha] */
const STOPS: [number, number, number, number, number][] = [
  [0.2, 220, 240, 255, 0],
  [1, 220, 240, 255, 130],
  [3, 160, 210, 255, 170],
  [7, 90, 160, 250, 200],
  [15, 50, 100, 220, 220],
  [30, 130, 70, 210, 235],
  [50, 200, 60, 180, 245],
];

export const SNOW_LEGEND: { cm: number; color: string }[] = STOPS.slice(1).map(([cm, r, g, b]) => ({
  cm,
  color: `rgb(${r}, ${g}, ${b})`,
}));

function snowColor(cm: number): [number, number, number, number] {
  if (!(cm > STOPS[0][0])) return [0, 0, 0, 0];
  const last = STOPS[STOPS.length - 1];
  if (cm >= last[0]) return [last[1], last[2], last[3], last[4]];
  let k = 1;
  while (STOPS[k][0] < cm) k++;
  const [c0, ...a] = STOPS[k - 1];
  const [c1, ...b] = STOPS[k];
  const t = (cm - c0) / (c1 - c0);
  const mix = (i: number): number => Math.round(a[i] + (b[i] - a[i]) * t);
  return [mix(0), mix(1), mix(2), mix(3)];
}

function renderFrame(values: number[]): Uint8ClampedArray {
  const size = IMAGE_SIZE;
  const out = new Uint8ClampedArray(size * size * 4);
  const cell = size / GRID_N;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const cm = sampleGrid(values, GRID_N, (x + 0.5) / cell - 0.5, (y + 0.5) / cell - 0.5);
      const [r, g, b, alpha] = snowColor(cm);
      if (alpha === 0) continue;
      const edge = Math.min(x, y, size - 1 - x, size - 1 - y) / cell;
      const i = (y * size + x) * 4;
      out[i] = r;
      out[i + 1] = g;
      out[i + 2] = b;
      out[i + 3] = Math.round(alpha * Math.min(edge / 0.75, 1));
    }
  }
  return out;
}

export interface SnowMapHandle {
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function frameLabel(end: number, nowMs: number): string {
  const hours = Math.round((end - nowMs) / HOUR_MS);
  const at = new Date(end);
  return `Cumul d'ici ${formatWeekday(at)} ${formatDayMonth(at)} ${formatTime(at)} (+${hours} h)`;
}

/** Monte la carte dans `container` (déjà dans la page). Ne lève jamais d'erreur. */
export function mountSnowMap(container: HTMLElement, position: Position): SnowMapHandle {
  const mapEl = el('div', 'map snow-map');
  const playBtn = el('button', 'radar-play', '▶');
  playBtn.type = 'button';
  playBtn.setAttribute('aria-label', 'Lecture / pause');
  const slider = el('input', 'radar-slider');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '0';
  slider.disabled = true;
  slider.setAttribute('aria-label', 'Échéance');
  const label = el('span', 'radar-time', 'Chargement de la carte…');
  const controls = el('div', 'radar-controls');
  controls.append(playBtn, slider);
  const legend = el('div', 'snow-legend');
  for (const item of SNOW_LEGEND) {
    const swatch = el('span', 'snow-swatch');
    swatch.style.background = item.color;
    legend.append(swatch, el('span', undefined, `${item.cm}`));
  }
  legend.append(el('span', undefined, 'cm'));
  container.append(mapEl, controls, label, legend);

  // Carte fixe (le défilement de la page ne la déplace pas) ; on navigue dans le temps avec la barre.
  const map = L.map(mapEl, {
    center: [position.lat, position.lon],
    zoom: 9,
    zoomControl: false,
    dragging: false,
    touchZoom: false,
    scrollWheelZoom: false,
    doubleClickZoom: false,
    boxZoom: false,
    keyboard: false,
  });
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 12,
    className: 'map-base',
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }).addTo(map);
  L.circleMarker([position.lat, position.lon], {
    radius: 6,
    color: '#ffffff',
    weight: 2,
    fillColor: '#4fc3f7',
    fillOpacity: 1,
  }).addTo(map);
  map.attributionControl.addAttribution('Prévision neige © <a href="https://open-meteo.com/">Open-Meteo</a>');

  let destroyed = false;
  let timer: number | undefined;
  let layers: L.ImageOverlay[] = [];
  let labels: string[] = [];
  let current = 0;
  let playing = false;

  function show(index: number): void {
    if (layers.length === 0) return;
    layers[current]?.setOpacity(0);
    current = index;
    layers[current].setOpacity(0.8);
    slider.value = String(index);
    label.textContent = labels[index];
  }

  function schedule(): void {
    window.clearTimeout(timer);
    if (!playing || destroyed) return;
    const atEnd = current === layers.length - 1;
    timer = window.setTimeout(() => {
      show(atEnd ? 0 : current + 1);
      schedule();
    }, atEnd ? LAST_FRAME_DELAY_MS : FRAME_DELAY_MS);
  }

  function setPlaying(value: boolean): void {
    playing = value;
    playBtn.textContent = playing ? '⏸' : '▶';
    schedule();
  }

  playBtn.addEventListener('click', () => setPlaying(!playing));
  slider.addEventListener('input', () => {
    setPlaying(false);
    show(Number(slider.value));
  });

  const nowMs = Date.now();
  fetchGrid(position, nowMs)
    .then((grid) => {
      if (destroyed) return;
      const bounds = gridBounds(grid.lat, grid.lon);
      const pointCount = GRID_N * GRID_N;
      const cumul = new Array<number>(pointCount).fill(0);
      for (let step = STEP_HOURS; step <= HORIZON_HOURS; step += STEP_HOURS) {
        const end = nowMs + step * HOUR_MS;
        const from = end - STEP_HOURS * HOUR_MS;
        grid.times.forEach((t, i) => {
          if (t > from && t <= end) grid.snow[i].forEach((v, p) => (cumul[p] += v ?? 0));
        });
        const url = toDataUrl(renderFrame(cumul), IMAGE_SIZE);
        if (url === null) throw new Error('Affichage impossible sur cet appareil.');
        layers.push(L.imageOverlay(url, bounds, { opacity: 0, interactive: false, className: 'nowcast-image' }).addTo(map));
        labels.push(frameLabel(end, nowMs));
      }
      slider.max = String(layers.length - 1);
      slider.disabled = false;
      // On s'arrête sur le cumul à 24 h, l'échéance la plus utile pour le lendemain.
      show(Math.min(layers.length - 1, 24 / STEP_HOURS - 1));
    })
    .catch((err: unknown) => {
      if (destroyed) return;
      label.textContent = `Carte indisponible. ${err instanceof Error ? err.message : ''}`;
      playBtn.disabled = true;
      layers = [];
      labels = [];
    });

  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => map.invalidateSize()) : undefined;
  resizeObserver?.observe(mapEl);

  return {
    destroy() {
      destroyed = true;
      window.clearTimeout(timer);
      resizeObserver?.disconnect();
      map.remove();
    },
  };
}
