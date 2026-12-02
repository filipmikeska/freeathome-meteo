import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// Referenční teplota vzduchu z profesionální stanice ČHMÚ Holešov (asi 10 km od Pacetluk).
// Zdroj: otevřená data ČHMÚ, https://opendata.chmi.cz/meteorology/climate/now/data/
// Soubor na každý den (UTC) s měřením po 10 minutách; ČHMÚ ho doplňuje jednou za hodinu
// (kolem :02), takže poslední hodnota je 10–70 minut stará.

const STATION = '0-20000-0-11774'; // WIGOS ID stanice Holešov
const BASE_URL = 'https://opendata.chmi.cz/meteorology/climate/now/data';
const ELEMENT = 'T'; // teplota vzduchu ve 2 m
const MAX_AGE_MS = 3 * 3600 * 1000; // starší měření už jako aktuální neukazujeme

const EMPTY = { temperature: null, timestamp: null };

// Odpověď drží CDN 10 minut — na ČHMÚ jde jen pár požadavků za hodinu bez ohledu na návštěvnost
const CACHE_HEADERS = {
  'Cache-Control': 'public, s-maxage=600, stale-while-revalidate=1800',
};

function fileUrl(date) {
  const ymd = date.toISOString().slice(0, 10).replace(/-/g, '');
  return `${BASE_URL}/10m-${STATION}-${ymd}.json`;
}

// Poslední platná teplota v denním souboru, nebo null (soubor ještě není / nemá data)
async function latestTemperature(date) {
  const response = await fetch(fileUrl(date), {
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) return null;

  const json = await response.json();
  // Řádky: [STATION, ELEMENT, DT, VAL, FLAG, QUALITY]
  const rows = json?.data?.data?.values;
  if (!Array.isArray(rows)) return null;

  let latest = null;
  for (const [, element, dt, value] of rows) {
    if (element !== ELEMENT || typeof value !== 'number') continue;
    if (!latest || dt > latest.timestamp) latest = { temperature: value, timestamp: dt };
  }
  return latest;
}

export async function GET() {
  try {
    const now = new Date();
    // Krátce po půlnoci UTC dnešní soubor ještě neexistuje → vezmeme včerejší
    const latest =
      (await latestTemperature(now)) ??
      (await latestTemperature(new Date(now.getTime() - 24 * 3600 * 1000)));

    if (!latest || now.getTime() - Date.parse(latest.timestamp) > MAX_AGE_MS) {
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
