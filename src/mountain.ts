/**
 * Prévisions « Montagne » : neige (chutes, hauteur au sol), iso 0 °C et conditions à deux altitudes
 * (pied et sommet des pistes). Une seule requête Open-Meteo pour les deux altitudes : le paramètre
 * `elevation` corrige la température selon l'altitude demandée.
 * La hauteur de neige au sol est celle du modèle (case de plusieurs km), pas une mesure de la station.
 */

export interface MountainSettings {
  /** Altitudes en mètres */
  base: number;
  top: number;
  /** auto : détecté sur OpenStreetMap ; manual : saisi ; estimate : altitude du lieu + 800 m (non enregistré) */
  source?: 'auto' | 'manual' | 'estimate';
  /** Nombre de remontées du domaine détecté */
  lifts?: number;
}

/** Une heure de prévision à une altitude. `time` : fin de l'heure (ms), comme dans Open-Meteo. */
export interface LevelHour {
  time: number;
  temperature: number | null;
  feelsLike: number | null;
  /** Neige tombée pendant l'heure qui précède `time`, en cm */
  snowfall: number;
  /** Hauteur de neige au sol, en cm */
  snowDepth: number | null;
  /** Altitude de l'isotherme 0 °C, en m */
  freezingLevel: number | null;
  wind: number | null;
  gust: number | null;
  /** Visibilité en m */
  visibility: number | null;
  code: number | null;
  isDay: boolean;
  /** Indice UV (null si absent, ou données en cache d'une version précédente) */
  uv?: number | null;
}

export interface MountainForecast {
  timezone: string | undefined;
  settings: MountainSettings;
  base: LevelHour[];
  top: LevelHour[];
}

const URL_BASE = 'https://api.open-meteo.com/v1/forecast';
const ELEVATION_URL = 'https://api.open-meteo.com/v1/elevation';
const SETTINGS_KEY = 'pluvia:mountain:settings:v1';
const CACHE_KEY = 'pluvia:mountain:forecast:v1';
const HOUR_MS = 60 * 60 * 1000;
/** Écart habituel entre l'iso 0 °C et la limite pluie-neige (estimation). */
export const SNOW_LINE_OFFSET_M = 300;

function readJson(key: string): unknown {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // stockage plein ou indisponible : on s'en passe
  }
}

function isSettings(value: unknown): value is MountainSettings {
  const v = value as Partial<MountainSettings> | null;
  return typeof v?.base === 'number' && typeof v?.top === 'number';
}

/** Altitudes enregistrées pour un lieu (clé de `selectionKey`), ou null si jamais réglées. */
export function loadSettings(key: string): MountainSettings | null {
  const all = readJson(SETTINGS_KEY) as Record<string, unknown> | null;
  const value = all?.[key];
  return isSettings(value) ? value : null;
}

export function saveSettings(key: string, settings: MountainSettings): void {
  const all = (readJson(SETTINGS_KEY) as Record<string, unknown> | null) ?? {};
  all[key] = settings;
  writeJson(SETTINGS_KEY, all);
}

/** Altitude du terrain au point donné (modèle numérique de terrain d'Open-Meteo, 90 m). */
export async function fetchElevation(lat: number, lon: number): Promise<number> {
  const params = new URLSearchParams({ latitude: lat.toFixed(4), longitude: lon.toFixed(4) });
  const res = await fetch(`${ELEVATION_URL}?${params.toString()}`);
  if (!res.ok) throw new Error(`Open-Meteo a répondu ${res.status}.`);
  const json = (await res.json()) as { elevation?: number[] };
  const value = json.elevation?.[0];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('Altitude inconnue.');
  return value;
}

export function buildMountainUrl(lat: number, lon: number, settings: MountainSettings): string {
  const params = new URLSearchParams({
    latitude: `${lat.toFixed(4)},${lat.toFixed(4)}`,
    longitude: `${lon.toFixed(4)},${lon.toFixed(4)}`,
    elevation: `${Math.round(settings.base)},${Math.round(settings.top)}`,
    hourly:
      'temperature_2m,apparent_temperature,snowfall,snow_depth,freezing_level_height,wind_speed_10m,wind_gusts_10m,visibility,weather_code,is_day,uv_index',
    past_days: '2',
    forecast_days: '7',
    timeformat: 'unixtime',
    timezone: 'auto',
  });
  return `${URL_BASE}?${params.toString()}`;
}

type Nums = (number | null)[] | undefined;

interface LevelResponse {
  timezone?: string;
  hourly?: {
    time?: number[];
    temperature_2m?: Nums;
    apparent_temperature?: Nums;
    snowfall?: Nums;
    snow_depth?: Nums;
    freezing_level_height?: Nums;
    wind_speed_10m?: Nums;
    wind_gusts_10m?: Nums;
    visibility?: Nums;
    weather_code?: Nums;
    is_day?: Nums;
    uv_index?: Nums;
  };
}

function parseLevel(json: LevelResponse): LevelHour[] {
  const h = json.hourly;
  const times = h?.time;
  if (!h || !Array.isArray(times)) throw new Error('Réponse Open-Meteo inattendue.');
  const at = (list: Nums, i: number): number | null => {
    const v = list?.[i];
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  return times.map((t, i) => {
    const depth = at(h.snow_depth, i);
    return {
      time: t * 1000,
      temperature: at(h.temperature_2m, i),
      feelsLike: at(h.apparent_temperature, i),
      snowfall: at(h.snowfall, i) ?? 0,
      snowDepth: depth === null ? null : depth * 100, // m -> cm
      freezingLevel: at(h.freezing_level_height, i),
      wind: at(h.wind_speed_10m, i),
      gust: at(h.wind_gusts_10m, i),
      visibility: at(h.visibility, i),
      code: at(h.weather_code, i),
      isDay: at(h.is_day, i) !== 0,
      uv: at(h.uv_index, i),
    };
  });
}

export function parseMountain(json: unknown, settings: MountainSettings): MountainForecast {
  const list = Array.isArray(json) ? (json as LevelResponse[]) : [];
  if (list.length !== 2) throw new Error('Réponse Open-Meteo inattendue.');
  return { timezone: list[0].timezone, settings, base: parseLevel(list[0]), top: parseLevel(list[1]) };
}

interface Cached {
  key: string;
  savedAt: number;
  forecast: MountainForecast;
}

/** Récupère la prévision ; hors ligne, relit la dernière reçue pour ce lieu et ces altitudes. */
export async function fetchMountain(
  key: string,
  lat: number,
  lon: number,
  settings: MountainSettings,
): Promise<{ forecast: MountainForecast; savedAt?: Date }> {
  const cacheKey = `${key}|${settings.base}|${settings.top}`;
  try {
    const res = await fetch(buildMountainUrl(lat, lon, settings));
    if (!res.ok) throw new Error(`Open-Meteo a répondu ${res.status}.`);
    const forecast = parseMountain(await res.json(), settings);
    writeJson(CACHE_KEY, { key: cacheKey, savedAt: Date.now(), forecast } satisfies Cached);
    return { forecast };
  } catch (err) {
    const cached = readJson(CACHE_KEY) as Cached | null;
    if (cached?.key === cacheKey && cached.forecast) return { forecast: cached.forecast, savedAt: new Date(cached.savedAt) };
    throw err;
  }
}

/** Neige tombée (cm) entre `from` et `to` (ms) : somme des heures qui se terminent dans cet intervalle. */
export function snowBetween(hours: LevelHour[], from: number, to: number): number {
  return hours.reduce((sum, h) => (h.time > from && h.time <= to ? sum + h.snowfall : sum), 0);
}

/** L'heure de prévision la plus proche de `now`. */
export function hourAt(hours: LevelHour[], now: number): LevelHour | undefined {
  let best: LevelHour | undefined;
  for (const h of hours) {
    if (!best || Math.abs(h.time - now) < Math.abs(best.time - now)) best = h;
  }
  return best;
}

export { HOUR_MS };
