/**
 * État des remontées et des pistes des Arcs, lu sur la page officielle de la station
 * (lecture non officielle, pour un usage personnel). La page est lue au plus une fois toutes
 * les 10 minutes grâce au cache de Cloudflare, puis convertie en JSON pour l'application.
 * Si la station change sa page, la lecture échoue proprement (liste vide, erreur 502).
 */

export const LESARCS_URL = 'https://www.lesarcs.com/fr/guide-pratique-les-arcs/domaines-et-remontees-mecaniques';
const CACHE_SECONDS = 600;

export type LiftStatus = 'open' | 'forecast' | 'closed';

export interface LiveItem {
  /** lift : remontée ; trail : piste ou espace ludique */
  kind: 'lift' | 'trail';
  name: string;
  /** Type de remontée (télésiège, télécabine…) ou de piste (green, blue, red, black, fun) */
  type: string;
  status: LiftStatus;
  /** Horaires « 9:00 », « 17:00 » (absents si non publiés) */
  opens?: string;
  closes?: string;
  message?: string;
}

export interface LiveSector {
  name: string;
  items: LiveItem[];
}

export interface LiveReport {
  source: string;
  fetchedAt: number;
  sectors: LiveSector[];
}

const LIFT_TYPES: Record<string, string> = {
  funicular: 'Funiculaire',
  tram: 'Téléphérique',
  gondola: 'Télécabine',
  'cabriolet-gondola': 'Cabriolet',
  'detachable-chairlift': 'Télésiège débrayable',
  'detachable-bubble-chairlift': 'Télésiège débrayable à bulles',
  chairlift: 'Télésiège',
  'surface-lift': 'Téléski',
  'rope-tow': 'Fil neige',
  'magic-carpet': 'Tapis',
};

function decode(text: string): string {
  return text
    .replace(/<[^>]*>/g, '')
    .replace(/&#0?39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function attr(tag: string, name: string): string | undefined {
  return new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1];
}

function parseItem(open: string, body: string): LiveItem | null {
  const kind = attr(open, 'data-item-type') === 'lift' ? 'lift' : 'trail';
  const name = decode(/class="LiveSkiLiftItem-name"[^>]*>([\s\S]*?)<\/span>/.exec(body)?.[1] ?? '');
  if (!name) return null;
  const rawStatus = attr(/class="LiveSkiLiftItem-status"[^>]*>/.exec(body)?.[0] ?? '', 'data-status');
  const status: LiftStatus = rawStatus === 'open' || rawStatus === 'forecast' ? rawStatus : 'closed';
  const times = [...body.matchAll(/<time datetime="([^"]*)"/g)].map((m) => m[1]);
  const message = decode(/class="LiveSkiLiftItem-message"[^>]*>([\s\S]*?)<\/p>/.exec(body)?.[1] ?? '');
  let type: string;
  if (kind === 'lift') {
    const icon = /#([a-z-]+?)-fill"/.exec(body)?.[1] ?? '';
    type = LIFT_TYPES[icon] ?? 'Remontée';
  } else {
    type = attr(open, 'data-trail-type') === 'FUN_ZONE' ? 'fun' : (attr(open, 'data-trail-color') || 'other');
  }
  return {
    kind,
    name,
    type,
    status,
    ...(times[0] ? { opens: times[0] } : {}),
    ...(times[1] ? { closes: times[1] } : {}),
    ...(message ? { message } : {}),
  };
}

/** Lit la page : noms de secteurs, puis remontées et pistes de chaque secteur, dans l'ordre du document. */
export function parseLiveLifts(html: string): LiveSector[] {
  const sectors: LiveSector[] = [];
  const pattern =
    /class="LiveSkiLiftsSector-name[^"]*"[^>]*>([\s\S]*?)<\/|<li class="LiveSkiLiftItem"([^>]*)>([\s\S]*?)<\/li>/g;
  for (const match of html.matchAll(pattern)) {
    if (match[1] !== undefined) {
      sectors.push({ name: decode(match[1]), items: [] });
      continue;
    }
    const item = parseItem(match[2] ?? '', match[3] ?? '');
    if (item && sectors.length > 0) sectors[sectors.length - 1].items.push(item);
  }
  return sectors.filter((s) => s.items.length > 0);
}

interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

/** Réponse JSON de /lesarcs, avec en-têtes CORS ; mise en cache 10 minutes. */
export async function handleLesArcs(cors: Record<string, string>, fetcher: typeof fetch = fetch): Promise<Response> {
  const cache = (globalThis as { caches?: { default?: CacheLike } }).caches?.default;
  const cacheKey = new Request('https://pluvia-cache.invalid/lesarcs');
  let payload: string | undefined;
  const cached = await cache?.match(cacheKey);
  if (cached) payload = await cached.text();

  if (!payload) {
    let response: Response;
    try {
      response = await fetcher(LESARCS_URL, {
        headers: { 'User-Agent': 'Pluvia (app meteo personnelle; https://github.com/lexahrro/pluvia)', 'Accept-Language': 'fr' },
        signal: AbortSignal.timeout(10_000),
      });
    } catch {
      return new Response(JSON.stringify({ error: 'Site des Arcs injoignable' }), {
        status: 502,
        headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    const sectors = response.ok ? parseLiveLifts(await response.text()) : [];
    if (sectors.length === 0) {
      return new Response(JSON.stringify({ error: `Lecture impossible (réponse ${response.status})` }), {
        status: 502,
        headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8' },
      });
    }
    const report: LiveReport = { source: LESARCS_URL, fetchedAt: Date.now(), sectors };
    payload = JSON.stringify(report);
    await cache?.put(
      cacheKey,
      new Response(payload, { headers: { 'Cache-Control': `max-age=${CACHE_SECONDS}`, 'Content-Type': 'application/json' } }),
    );
  }
  return new Response(payload, {
    status: 200,
    headers: { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'max-age=300' },
  });
}
