import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// Referenční teplota vzduchu z profesionální stanice ČHMÚ Holešov (asi 10 km od Pacetluk).
//
// Dva zdroje stejného měření (stejná stanice, teplota ve 2 m po 10 minutách):
// 1. Data, ze kterých kreslí graf web chmi.cz. Zpoždění asi 10–20 minut. Není to
//    dokumentované rozhraní, může se změnit — proto je tu záloha.
// 2. Otevřená data ČHMÚ (opendata.chmi.cz). Soubor na každý den (UTC), doplňovaný
//    jen jednou za hodinu (kolem :02), takže poslední hodnota je 10–70 minut stará.

const WEB_URL =
  'https://data-provider.chmi.cz/api/graphs/graf.meteo-stanice.teplota-10m/B1HOLE01';

const STATION = '0-20000-0-11774'; // WIGOS ID stanice Holešov
const OPENDATA_URL = 'https://opendata.chmi.cz/meteorology/climate/now/data';
const ELEMENT = 'T'; // teplota vzduchu ve 2 m

const MAX_AGE_MS = 3 * 3600 * 1000; // starší měření už jako aktuální neukazujeme
const TIMEOUT_MS = 8000;

const EMPTY = { temperature: null, timestamp: null, source: null };

// Odpověď drží CDN 5 minut — na ČHMÚ jde nejvýš 12 požadavků za hodinu bez ohledu na návštěvnost
const CACHE_HEADERS = {
  'Cache-Control': 'public, s-maxage=300, stale-while-revalidate=600',
};

// Poslední platná teplota z dat pro graf na webu ČHMÚ, nebo null
async function latestFromWeb() {
  const response = await fetch(WEB_URL, {
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) return null;

  const json = await response.json();
  // Body: { timestamp: "2026-12-02T09:30:00Z", values: { T: "-8.6", TPM: null } }
  const points = json?.dataPoints;
  if (!Array.isArray(points)) return null;

  let latest = null;
  for (const point of points) {
    const raw = point?.values?.[ELEMENT];
    if (raw == null || raw === '') continue; // Number(null) by dalo 0 °C
    const value = Number(raw);
    if (!Number.isFinite(value) || typeof point.timestamp !== 'string') continue;
    if (!latest || point.timestamp > latest.timestamp) {
      latest = { temperature: value, timestamp: point.timestamp, source: 'web' };
    }
  }
  return latest;
}

function openDataUrl(date) {
  const ymd = date.toISOString().slice(0, 10).replace(/-/g, '');
  return `${OPENDATA_URL}/10m-${STATION}-${ymd}.json`;
}

// Poslední platná teplota v denním souboru otevřených dat, nebo null (soubor ještě není / nemá data)
async function latestFromOpenDataFile(date) {
  const response = await fetch(openDataUrl(date), {
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) return null;

  const json = await response.json();
  // Řádky: [STATION, ELEMENT, DT, VAL, FLAG, QUALITY]
  const rows = json?.data?.data?.values;
  if (!Array.isArray(rows)) return null;

  let latest = null;
  for (const [, element, dt, value] of rows) {
    if (element !== ELEMENT || typeof value !== 'number') continue;
    if (!latest || dt > latest.timestamp) {
      latest = { temperature: value, timestamp: dt, source: 'opendata' };
    }
  }
  return latest;
}

async function latestFromOpenData(now) {
  // Krátce po půlnoci UTC dnešní soubor ještě neexistuje → vezmeme včerejší
  return (
    (await latestFromOpenDataFile(now)) ??
    (await latestFromOpenDataFile(new Date(now.getTime() - 24 * 3600 * 1000)))
  );
}

const isFresh = (reading, now) =>
  !!reading && now.getTime() - Date.parse(reading.timestamp) <= MAX_AGE_MS;

export async function GET() {
  try {
    const now = new Date();

    // Výpadek nebo změna rozhraní webu ČHMÚ nesmí shodit zálohu z otevřených dat
    let latest = await latestFromWeb().catch(() => null);
    if (!isFresh(latest, now)) latest = await latestFromOpenData(now);

    if (!isFresh(latest, now)) {
      return NextResponse.json(EMPTY, { headers: CACHE_HEADERS });
    }
    return NextResponse.json(latest, { headers: CACHE_HEADERS });
  } catch (error) {
    // Nepovinný doplněk — výpadek ČHMÚ nesmí shodit dlaždici teploty.
    // Chybu cachujeme jen krátce, aby se řádek brzy vrátil.
    return NextResponse.json(EMPTY, {
      headers: { 'Cache-Control': 'public, s-maxage=60' },
    });
  }
}
