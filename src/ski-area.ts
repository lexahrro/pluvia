/**
 * Détection automatique du domaine skiable autour d'un lieu, à partir des remontées mécaniques
 * d'OpenStreetMap (service gratuit Overpass). On part des remontées proches du lieu, puis on ajoute
 * de proche en proche celles qui s'y raccordent (gares à moins de LINK_KM) : on obtient le domaine
 * relié, sans mélanger une station voisine non reliée. Le pied et le sommet sont les gares la plus
 * basse et la plus haute, dont l'altitude est lue sur le modèle de terrain d'Open-Meteo.
 */

/** Plusieurs serveurs Overpass : ils sont souvent saturés, on passe au suivant en cas d'échec. */
const OVERPASS_HOSTS = [
  'https://overpass-api.de/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
];
const ELEVATION_URL = 'https://api.open-meteo.com/v1/elevation';
const SEARCH_RADIUS_M = 10_000;
/** Une remontée doit avoir une gare à moins de SEED_KM du lieu pour lancer la recherche. */
const SEED_KM = 3;
const LINK_KM = 1.2;
const HOST_TIMEOUT_MS = 15_000;
const LIFT_TYPES = 'cable_car|gondola|mixed_lift|chair_lift|drag_lift|t-bar|j-bar|platter|rope_tow';

export interface SkiArea {
  base: number;
  top: number;
  lifts: number;
}

interface LatLon {
  lat: number;
  lon: number;
}

interface OverpassResponse {
  elements?: { geometry?: LatLon[] }[];
}

function distanceKm(a: LatLon, b: LatLon): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(x));
}

async function fetchLifts(lat: number, lon: number): Promise<LatLon[][]> {
  const query =
    `[out:json][timeout:25];way(around:${SEARCH_RADIUS_M},${lat.toFixed(5)},${lon.toFixed(5)})` +
    `["aerialway"~"^(${LIFT_TYPES})$"];out geom;`;
  let lastError: unknown;
  for (const host of OVERPASS_HOSTS) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), HOST_TIMEOUT_MS);
    try {
      const res = await fetch(host, { method: 'POST', body: new URLSearchParams({ data: query }), signal: controller.signal });
      if (!res.ok) throw new Error(`Overpass a répondu ${res.status}.`);
      const json = (await res.json()) as OverpassResponse;
      if (!Array.isArray(json.elements)) throw new Error('Réponse Overpass inattendue.');
      return json.elements
        .map((e) => e.geometry ?? [])
        .filter((g) => g.length >= 2)
        .map((g) => [g[0], g[g.length - 1]]);
    } catch (err) {
      lastError = err;
    } finally {
      window.clearTimeout(timer);
    }
  }
  throw lastError instanceof Error ? lastError : new Error('OpenStreetMap ne répond pas.');
}

/** Garde les remontées proches du lieu et celles qui s'y raccordent, de proche en proche. */
export function connectedLifts(lifts: LatLon[][], origin: LatLon): LatLon[][] {
  const kept = new Set<number>();
  lifts.forEach((ends, i) => {
    if (ends.some((p) => distanceKm(p, origin) < SEED_KM)) kept.add(i);
  });
  let grew = kept.size > 0;
  while (grew) {
    grew = false;
    lifts.forEach((ends, i) => {
      if (kept.has(i)) return;
      for (const k of kept) {
        if (ends.some((a) => lifts[k].some((b) => distanceKm(a, b) < LINK_KM))) {
          kept.add(i);
          grew = true;
          break;
        }
      }
    });
  }
  return [...kept].map((i) => lifts[i]);
}

async function fetchElevations(points: LatLon[]): Promise<number[]> {
  const result: number[] = [];
  for (let i = 0; i < points.length; i += 100) {
    const chunk = points.slice(i, i + 100);
    const params = new URLSearchParams({
      latitude: chunk.map((p) => p.lat.toFixed(5)).join(','),
      longitude: chunk.map((p) => p.lon.toFixed(5)).join(','),
    });
    const res = await fetch(`${ELEVATION_URL}?${params.toString()}`);
    if (!res.ok) throw new Error(`Open-Meteo a répondu ${res.status}.`);
    const json = (await res.json()) as { elevation?: number[] };
    if (!Array.isArray(json.elevation) || json.elevation.length !== chunk.length) throw new Error('Altitudes inconnues.');
    result.push(...json.elevation);
  }
  return result;
}

/** Domaine skiable autour du lieu, ou null s'il n'y a pas de remontée à moins de 3 km. Peut lever une erreur réseau. */
export async function detectSkiArea(lat: number, lon: number): Promise<SkiArea | null> {
  const lifts = connectedLifts(await fetchLifts(lat, lon), { lat, lon });
  if (lifts.length === 0) return null;
  const elevations = (await fetchElevations(lifts.flat())).filter((e) => Number.isFinite(e));
  if (elevations.length === 0) return null;
  const base = Math.round(Math.min(...elevations) / 10) * 10;
  const top = Math.round(Math.max(...elevations) / 10) * 10;
  if (top - base < 50) return null;
  return { base, top, lifts: lifts.length };
}
