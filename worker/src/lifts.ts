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

/* ---------- Webcams ---------- */

export const LESARCS_WEBCAMS_URL = 'https://www.lesarcs.com/fr/livecams-et-webcams';
const WEBCAMS_CACHE_SECONDS = 3600;

export interface Webcam {
  name: string;
  /** Secteur (« Arc 1800 »…), si indiqué */
  locality?: string;
  /** Image fixe (webcam) ou vignette (livecam), sans paramètre de rafraîchissement */
  image: string;
  /** Page de la webcam sur le site de la station */
  page: string;
  /** Identifiant de la vidéo YouTube pour les livecams (direct) */
  youtubeId?: string;
}

/** Lit les vignettes de la page « Livecams et webcams ». N'accepte que des images https. */
export function parseWebcams(html: string): Webcam[] {
  const cams: Webcam[] = [];
  const seen = new Set<string>();
  for (const match of html.matchAll(/<article class="node_teaser_small"[\s\S]*?<\/article>/g)) {
    const block = match[0];
    const img = /<img[^>]*src="(https:\/\/[^"]+)"[^>]*alt="([^"]*)"/.exec(block);
    const link = /<a href="([^"]+)"[^>]*node_teaser_small-title[^>]*>([\s\S]*?)<\/a>/.exec(block);
    if (!img || !link) continue;
    const image = img[1].replace(/&amp;/g, '&').replace(/[?&]refreshed=\d+/, '');
    const page = new URL(link[1].replace(/&amp;/g, '&'), LESARCS_WEBCAMS_URL).toString();
    if (seen.has(page)) continue;
    seen.add(page);
    const name = decode(link[2]) || decode(img[2]);
    const locality = decode(/node_teaser_small-locality[\s\S]*?<span>([\s\S]*?)<\/span>/.exec(block)?.[1] ?? '');
    const youtubeId = /i\.ytimg\.com\/vi\/([\w-]{6,20})\//.exec(image)?.[1];
    cams.push({ name, image, page, ...(locality ? { locality } : {}), ...(youtubeId ? { youtubeId } : {}) });
  }
  return cams;
}

/** Réponse JSON de /lesarcs/webcams ; mise en cache 1 heure (la liste change rarement). */
export async function handleLesArcsWebcams(cors: Record<string, string>, fetcher: typeof fetch = fetch): Promise<Response> {
  const cache = (globalThis as { caches?: { default?: CacheLike } }).caches?.default;
  const cacheKey = new Request('https://pluvia-cache.invalid/lesarcs-webcams');
  const headers = { ...cors, 'Content-Type': 'application/json; charset=utf-8' };
  const cached = await cache?.match(cacheKey);
  if (cached) return new Response(await cached.text(), { status: 200, headers: { ...headers, 'Cache-Control': 'max-age=600' } });

  let cams: Webcam[] = [];
  let status = 0;
  try {
    const response = await fetcher(LESARCS_WEBCAMS_URL, {
      headers: { 'User-Agent': 'Pluvia (app meteo personnelle; https://github.com/lexahrro/pluvia)', 'Accept-Language': 'fr' },
      signal: AbortSignal.timeout(10_000),
    });
    status = response.status;
    if (response.ok) cams = parseWebcams(await response.text());
  } catch {
    // site injoignable
  }
  if (cams.length === 0) {
    return new Response(JSON.stringify({ error: `Lecture impossible (réponse ${status})` }), { status: 502, headers });
  }
  const payload = JSON.stringify({ source: LESARCS_WEBCAMS_URL, fetchedAt: Date.now(), webcams: cams });
  await cache?.put(
    cacheKey,
    new Response(payload, { headers: { 'Cache-Control': `max-age=${WEBCAMS_CACHE_SECONDS}`, 'Content-Type': 'application/json' } }),
  );
  return new Response(payload, { status: 200, headers: { ...headers, 'Cache-Control': 'max-age=600' } });
}
