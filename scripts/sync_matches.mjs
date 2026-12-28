import { createClient } from '@supabase/supabase-js';

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  API_FOOTBALL_KEY,
  STATSHUB_ENDPOINT,
  STATSHUB_TOKEN,
  GEMINI_API_KEY,
  ODDS_API_KEY,
  ODDSPAPI_API_KEY
} = process.env;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !API_FOOTBALL_KEY) {
  throw new Error('Eksik env.');
}

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);
const ALLOWED_LEAGUES = new Set([203, 39, 88, 144, 61, 94, 135, 78, 140, 71, 40, 307]);
const LOCK_STATUSES = new Set(['1H', 'HT', '2H', 'ET', 'BT', 'P', 'FT', 'AET', 'PEN', 'LIVE']);
const DONE_STATUSES = new Set(['FT', 'AET', 'PEN']);
const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const MIN_ODD = 1.40;
const MAX_ODD = 2.40;

const LEAGUE_PROFILE = {
  78:  { pace: 1.24, corners: 10.1, cards: 4.1, offsides: 3.6, oddsSport: 'soccer_germany_bundesliga' },
  88:  { pace: 1.26, corners: 10.5, cards: 3.9, offsides: 3.8, oddsSport: 'soccer_netherlands_eredivisie' },
  144: { pace: 1.19, corners: 9.9,  cards: 4.4, offsides: 3.5, oddsSport: 'soccer_belgium_first_div' },
  61:  { pace: 1.08, corners: 9.5,  cards: 4.2, offsides: 3.4, oddsSport: 'soccer_france_ligue_one' },
  39:  { pace: 1.13, corners: 10.7, cards: 4.0, offsides: 3.7, oddsSport: 'soccer_epl' },
  40:  { pace: 1.06, corners: 10.3, cards: 4.3, offsides: 3.4, oddsSport: 'soccer_efl_champ' },
  71:  { pace: 1.04, corners: 10.0, cards: 5.2, offsides: 3.6, oddsSport: 'soccer_brazil_campeonato' },
  203: { pace: 1.02, corners: 9.7,  cards: 5.0, offsides: 3.5, oddsSport: 'soccer_turkey_super_league' },
  94:  { pace: 1.02, corners: 9.6,  cards: 4.8, offsides: 3.4, oddsSport: 'soccer_portugal_primeira_liga' },
  135: { pace: 0.98, corners: 9.4,  cards: 4.7, offsides: 3.9, oddsSport: 'soccer_italy_serie_a' },
  140: { pace: 0.98, corners: 9.3,  cards: 4.9, offsides: 3.8, oddsSport: 'soccer_spain_la_liga' },
  307: { pace: 1.18, corners: 9.5,  cards: 4.1, offsides: 3.5, oddsSport: 'soccer_saudi_arabia_pro_league' }
};

const todayTR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const poisson = (k, lam) => {
  let r = Math.exp(-lam);
  for (let i = 1; i <= k; i++) r *= lam / i;
  return r;
};
const poissonCdf = (maxK, lam) => {
  let sum = 0;
  for (let k = 0; k <= maxK; k++) sum += poisson(k, lam);
  return clamp(sum, 0, 1);
};

let cachedModels = null;

function cleanEditorialNote(raw, fallback) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  t = t
    .replace(/\b(xG|Poisson|algoritma|model(in|i|e)?|olasılık(la|lı)?|simülasyon|konsensüs|oran(ı|ın|a|da)?|bahis|bülten)\b/gi, '')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:oran(?:lı|lık)?|x)\b/gi, '')
    .replace(/(^|\s)\d+[.,]\d+(?=\s|$|[.,;:])/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
  if (t.length < 65) return fallback;
  return t.slice(0, 380);
}

function normalizeMarketKey(raw) {
  const k = String(raw || '').trim().toUpperCase();
  const map = {
    'MS 1': 'MS 1', '1': 'MS 1', 'HOME': 'MS 1',
    'MS X': 'MS X', 'X': 'MS X', 'DRAW': 'MS X',
    'MS 2': 'MS 2', '2': 'MS 2', 'AWAY': 'MS 2',
    '1-X ÇİFTE ŞANS': '1-X Çifte Şans', '1X': '1-X Çifte Şans',
    '1-2 ÇİFTE ŞANS': '1-2 Çifte Şans', '12': '1-2 Çifte Şans',
    'X-2 ÇİFTE ŞANS': 'X-2 Çifte Şans', 'X2': 'X-2 Çifte Şans',
    '0.5 ÜST': '0.5 ÜST', 'OVER 0.5': '0.5 ÜST',
    '1.5 ÜST': '1.5 ÜST', 'OVER 1.5': '1.5 ÜST',
    '2.5 ÜST': '2.5 ÜST', 'OVER 2.5': '2.5 ÜST',
    '2.5 ALT': '2.5 ALT', 'UNDER 2.5': '2.5 ALT',
    '3.5 ÜST': '3.5 ÜST', 'OVER 3.5': '3.5 ÜST',
    '3.5 ALT': '3.5 ALT', 'UNDER 3.5': '3.5 ALT',
    '4.5 ÜST': '4.5 ÜST', 'OVER 4.5': '4.5 ÜST',
    '4.5 ALT': '4.5 ALT', 'UNDER 4.5': '4.5 ALT',
    'KG VAR': 'KG Var', 'BTTS YES': 'KG Var', 'BTTS_YES': 'KG Var', 'YES': 'KG Var',
    'KG YOK': 'KG Yok', 'BTTS NO': 'KG Yok', 'BTTS_NO': 'KG Yok', 'NO': 'KG Yok',
    'MS 1 & KG VAR': 'MS 1 & KG Var',
    'MS 1 & KG YOK': 'MS 1 & KG Yok',
    'MS 2 & KG VAR': 'MS 2 & KG Var',
    'MS 2 & KG YOK': 'MS 2 & KG Yok',
    'MS 1 & 2.5 ÜST': 'MS 1 & 2.5 ÜST',
    'MS 1 & 2.5 ALT': 'MS 1 & 2.5 ALT',
    'MS 1 & 3.5 ALT': 'MS 1 & 3.5 ALT',
    'KORNER 9.5 ÜST': 'Korner 9.5 ÜST',
    'KORNER 9.5 ALT': 'Korner 9.5 ALT',
    'KART 4.5 ÜST': 'Kart 4.5 ÜST',
    'KART 4.5 ALT': 'Kart 4.5 ALT',
    'OFSAYT 3.5 ÜST': 'Ofsayt 3.5 ÜST',
    '3+ GOL & 9+ KORNER': '3+ Gol & 9+ Korner'
  };
  return map[k] || null;
}

function isWon(pick, h, a) {
  if (h == null || a == null) return false;
  const p = String(pick || '').toUpperCase();
  const tot = h + a;
  if (p === 'MS 1') return h > a;
  if (p === 'MS X') return h === a;
  if (p === 'MS 2') return a > h;
  if (p === '1-X ÇİFTE ŞANS') return h >= a;
  if (p === '1-2 ÇİFTE ŞANS') return h !== a;
  if (p === 'X-2 ÇİFTE ŞANS') return a >= h;
  if (p === '0.5 ÜST') return tot >= 1;
  if (p === '1.5 ÜST') return tot >= 2;
  if (p === '2.5 ÜST') return tot >= 3;
  if (p === '2.5 ALT') return tot <= 2;
  if (p === '3.5 ÜST') return tot >= 4;
  if (p === '3.5 ALT') return tot <= 3;
  if (p === '4.5 ÜST') return tot >= 5;
  if (p === '4.5 ALT') return tot <= 4;
  if (p === 'KG VAR') return h > 0 && a > 0;
  if (p === 'KG YOK') return h === 0 || a === 0;
  if (p === 'MS 1 & KG VAR') return h > a && h > 0 && a > 0;
  if (p === 'MS 1 & KG YOK') return h > a && (h === 0 || a === 0);
  if (p === 'MS 2 & KG VAR') return a > h && h > 0 && a > 0;
  if (p === 'MS 2 & KG YOK') return a > h && (h === 0 || a === 0);
  if (p === 'MS 1 & 2.5 ÜST') return h > a && tot >= 3;
  if (p === 'MS 1 & 2.5 ALT') return h > a && tot <= 2;
  if (p === 'MS 1 & 3.5 ALT') return h > a && tot <= 3;
  return false;
}

function matchTeamName(a, b) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const na = norm(a), nb = norm(b);
  return Boolean(na && nb && (na.includes(nb) || nb.includes(na)));
}

function parseOddsEvents(events, map) {
  for (const ev of events || []) {
    const markets = {};
    for (const bm of ev.bookmakers || []) {
      for (const m of bm.markets || []) {
        const key = m.key;
        for (const o of m.outcomes || []) {
          const price = Number(o.price);
          if (!Number.isFinite(price)) continue;
          let mapped = null;
          if (key === 'h2h') {
            if (o.name === ev.home_team) mapped = 'MS 1';
            else if (o.name === 'Draw') mapped = 'MS X';
            else if (o.name === ev.away_team) mapped = 'MS 2';
          } else if (key === 'totals' || key === 'alternate_totals') {
            const pt = Number(o.point);
            if (o.name === 'Over' && [0.5, 1.5, 2.5, 3.5, 4.5].includes(pt)) mapped = `${pt} ÜST`;
            if (o.name === 'Under' && [2.5, 3.5, 4.5].includes(pt)) mapped = `${pt} ALT`;
          } else if (key === 'btts') {
            if (o.name === 'Yes') mapped = 'KG Var';
            if (o.name === 'No') mapped = 'KG Yok';
          }
          if (mapped && (!markets[mapped] || price > markets[mapped])) markets[mapped] = price;
        }
      }
    }
    if (Object.keys(markets).length) map.set(`${ev.home_team}__${ev.away_team}`, markets);
  }
}

async function fetchTheOddsMap(leagueId) {
  const map = new Map();
  const sport = LEAGUE_PROFILE[Number(leagueId)]?.oddsSport;
  if (!ODDS_API_KEY || !sport) return map;

  const marketSets = ['h2h,totals,btts,alternate_totals', 'h2h,totals,btts', 'h2h,totals'];
  for (const marketsParam of marketSets) {
    try {
      const url = `https://api.the-odds-api.com/v4/sports/${sport}/odds?apiKey=${ODDS_API_KEY}&regions=eu&markets=${marketsParam}`;
      const res = await fetch(url);
      if (!res.ok) continue;
      const events = await res.json();
      parseOddsEvents(events, map);
      if (map.size) return map;
    } catch { /* fallback dene */ }
  }
  return map;
}

async function fetchOddsPapiMarkets(fix) {
  if (!ODDSPAPI_API_KEY) return null;
  try {
    const date = todayTR();
    const u = new URL('https://api.oddspapi.io/v4/fixtures');
    u.searchParams.set('apiKey', ODDSPAPI_API_KEY);
    u.searchParams.set('sportId', '10');
    u.searchParams.set('from', `${date}T00:00:00Z`);
    u.searchParams.set('to', `${date}T23:59:59Z`);
    const res = await fetch(u);
    if (!res.ok) return null;
    const payload = await res.json();
    const list = Array.isArray(payload) ? payload : (payload?.data || []);
    const hit = list.find((item) =>
      matchTeamName(fix.teams.home.name, item.participant1Name || item.homeTeam || '') &&
      matchTeamName(fix.teams.away.name, item.participant2Name || item.awayTeam || '')
    );
    const fixtureId = hit?.fixtureId || hit?.id;
    if (!fixtureId) return null;

    await sleep(400);
    const oUrl = new URL('https://api.oddspapi.io/v4/odds');
    oUrl.searchParams.set('apiKey', ODDSPAPI_API_KEY);
    oUrl.searchParams.set('fixtureId', String(fixtureId));
    const oRes = await fetch(oUrl);
    if (!oRes.ok) return null;
    const oPayload = await oRes.json();

    const markets = {};
    const bookmakers = oPayload?.bookmakers || oPayload?.data?.bookmakers || {};
    for (const bm of Object.values(bookmakers)) {
      for (const [, outcomes] of Object.entries(bm?.markets || {})) {
        for (const [outcomeId, detail] of Object.entries(outcomes || {})) {
          const price = Number(detail?.price ?? detail);
          if (!Number.isFinite(price)) continue;
          const mapped = normalizeMarketKey(outcomeId);
          if (mapped && (!markets[mapped] || price > markets[mapped])) markets[mapped] = price;
        }
      }
    }
    return Object.keys(markets).length ? markets : null;
  } catch { return null; }
}

async function fetchStatsHubMarkets(fix) {
  if (!STATSHUB_ENDPOINT) return null;
  try {
    const u = new URL(STATSHUB_ENDPOINT);
    u.searchParams.set('fixture_id', String(fix.fixture.id));
    u.searchParams.set('league_id', String(fix.league.id || ''));
    u.searchParams.set('home', fix.teams.home.name);
    u.searchParams.set('away', fix.teams.away.name);
    const headers = STATSHUB_TOKEN ? { Authorization: `Bearer ${STATSHUB_TOKEN}` } : {};
    const res = await fetch(u, { headers });
    if (!res.ok) return null;
    const d = await res.json();
    if (!d?.markets || typeof d.markets !== 'object') return null;
    const markets = {};
    for (const [rawKey, rawOdd] of Object.entries(d.markets)) {
      const normKey = normalizeMarketKey(rawKey);
      const price = Number(rawOdd);
      if (normKey && Number.isFinite(price)) markets[normKey] = price;
    }
    return Object.keys(markets).length ? markets : null;
  } catch { return null; }
}

function findTheOdds(fix, oddsMap) {
  for (const [k, v] of oddsMap.entries()) {
    const [oh, oa] = k.split('__');
    if (matchTeamName(fix.teams.home.name, oh) && matchTeamName(fix.teams.away.name, oa)) return v;
  }
  return null;
}

async function getRealRates(teamId, leagueId, season, isHome, cache) {
  const key = `${teamId}:${leagueId}:${season}:${isHome ? 'H' : 'A'}`;
  if (cache.has(key)) return cache.get(key);
  try {
    const res = await fetch(`https://v3.football.api-sports.io/teams/statistics?team=${teamId}&league=${leagueId}&season=${season}`, {
      headers: { 'x-apisports-key': API_FOOTBALL_KEY }
    });
    const r = res.ok ? (await res.json())?.response : null;
    const side = isHome ? 'home' : 'away';
    const played = Number(r?.fixtures?.played?.[side] || 0);
    if (!played) return cache.set(key, null), null;
    const gf = Number(r.goals?.for?.total?.[side] || 0) / played;
    const ga = Number(r.goals?.against?.total?.[side] || 0) / played;
    const formStr = String(r.form || '').slice(-5);
    const pts = [...formStr].reduce((s, c) => s + (c === 'W' ? 3 : c === 'D' ? 1 : 0), 0);
    const out = { played, gf, ga, form: formStr.length ? pts / (formStr.length * 3) : 0.5, formStr };
    return cache.set(key, out), out;
  } catch { return cache.set(key, null), null; }
}

async function getRealRecentStats(teamId, leagueId, cache) {
  const key = `rec:${teamId}:${leagueId}`;
  if (cache.has(key)) return cache.get(key);
  try {
    const res = await fetch(`https://v3.football.api-sports.io/fixtures?team=${teamId}&league=${leagueId}&last=5&status=FT`, {
      headers: { 'x-apisports-key': API_FOOTBALL_KEY }
    });
    if (!res.ok) return cache.set(key, null), null;
    const fixtures = (await res.json())?.response || [];
    if (!fixtures.length) return cache.set(key, null), null;

    let cSum = 0, ySum = 0, oSum = 0, n = 0;
    for (const f of fixtures.slice(0, 4)) {
      const sRes = await fetch(`https://v3.football.api-sports.io/fixtures/statistics?fixture=${f.fixture.id}&team=${teamId}`, {
        headers: { 'x-apisports-key': API_FOOTBALL_KEY }
      });
      if (!sRes.ok) continue;
      const stats = (await sRes.json())?.response?.[0]?.statistics || [];
      const val = (t) => Number(stats.find((x) => x.type === t)?.value || 0);
      cSum += val('Corner Kicks');
      ySum += val('Yellow Cards') + val('Red Cards');
      oSum += val('Offsides');
      n++;
    }
    if (!n) return cache.set(key, null), null;
    const out = { n, corners: +(cSum / n).toFixed(1), cards: +(ySum / n).toFixed(1), offsides: +(oSum / n).toFixed(1) };
    return cache.set(key, out), out;
  } catch { return cache.set(key, null), null; }
}

function computePoisson(hS, aS, leagueId, hRec, aRec) {
  const prof = LEAGUE_PROFILE[Number(leagueId)] || { pace: 1.02, corners: 9.8, cards: 4.5, offsides: 3.5 };
  const lH = clamp((hS.gf * 0.58 + aS.ga * 0.42) * prof.pace, 0.35, 4.2);
  const lA = clamp((aS.gf * 0.58 + hS.ga * 0.42) * prof.pace, 0.25, 3.6);
  let p1 = 0, pX = 0, p2 = 0, pO05 = 0, pO15 = 0, pO25 = 0, pO35 = 0, pO45 = 0, pBtts = 0;
  const grid = [];

  for (let h = 0; h <= 6; h++) {
    const ph = poisson(h, lH);
    for (let a = 0; a <= 6; a++) {
      const p = ph * poisson(a, lA);
      const tot = h + a;
      if (h > a) p1 += p; else if (h === a) pX += p; else p2 += p;
      if (tot >= 1) pO05 += p;
      if (tot >= 2) pO15 += p;
      if (tot >= 3) pO25 += p;
      if (tot >= 4) pO35 += p;
      if (tot >= 5) pO45 += p;
      if (h >= 1 && a >= 1) pBtts += p;
      grid.push({ h, a, p });
    }
  }
  grid.sort((x, y) => y.p - x.p);

  const hasRec = Boolean(hRec && aRec);
  const lamCorners = hasRec ? clamp(hRec.corners + aRec.corners, 3, 18) : null;
  const lamCards   = hasRec ? clamp(hRec.cards + aRec.cards, 1, 10)     : null;
  const lamOff     = hasRec ? clamp(hRec.offsides + aRec.offsides, 0.5, 9) : null;

  const pCorner95 = lamCorners != null ? 1 - poissonCdf(9, lamCorners) : null;
  const pCard45   = lamCards   != null ? 1 - poissonCdf(4, lamCards)   : null;
  const pOff35    = lamOff     != null ? 1 - poissonCdf(3, lamOff)     : null;

  const probs = {
    'MS 1': p1, 'MS X': pX, 'MS 2': p2,
    '1-X Çifte Şans': p1 + pX, '1-2 Çifte Şans': p1 + p2, 'X-2 Çifte Şans': pX + p2,
    '0.5 ÜST': pO05, '1.5 ÜST': pO15, '2.5 ÜST': pO25, '2.5 ALT': 1 - pO25,
    '3.5 ÜST': pO35, '3.5 ALT': 1 - pO35, '4.5 ÜST': pO45, '4.5 ALT': 1 - pO45,
    'KG Var': pBtts, 'KG Yok': 1 - pBtts,
    'MS 1 & KG Var': p1 * pBtts, 'MS 1 & KG Yok': p1 * (1 - pBtts),
    'MS 2 & KG Var': p2 * pBtts, 'MS 2 & KG Yok': p2 * (1 - pBtts),
    'MS 1 & 2.5 ÜST': p1 * pO25, 'MS 1 & 2.5 ALT': p1 * (1 - pO25), 'MS 1 & 3.5 ALT': p1 * (1 - pO35)
  };

  if (pCorner95 != null) {
    probs['Korner 9.5 ÜST'] = pCorner95;
    probs['Korner 9.5 ALT'] = 1 - pCorner95;
    probs['3+ Gol & 9+ Korner'] = pO25 * pCorner95;
  }
  if (pCard45 != null) {
    probs['Kart 4.5 ÜST'] = pCard45;
    probs['Kart 4.5 ALT'] = 1 - pCard45;
  }
  if (pOff35 != null) {
    probs['Ofsayt 3.5 ÜST'] = pOff35;
  }

  return { grid, probs };
}

function isTextCapableFlash(name) {
  const n = name.toLowerCase();
  return n.includes('flash') && !/(tts|audio|image|live|native-audio|embedding|veo|imagen)/.test(n);
}

async function discoverGeminiModels(key) {
  if (cachedModels) return cachedModels;
  const preferred = ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-flash-latest'];
  try {
    let res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', { headers: { 'x-goog-api-key': key } });
    if (!res.ok) res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`);
    if (!res.ok) return (cachedModels = preferred);
    const data = await res.json();
    const discovered = (data?.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(isTextCapableFlash);
    cachedModels = [...new Set([...preferred, ...discovered])].slice(0, 3);
    return cachedModels;
  } catch { return (cachedModels = preferred); }
}

async function writeNoteOnly(fix, pick, hS, aS, rec) {
  const fallback = `${fix.teams.home.name} iç sahada ${hS.gf.toFixed(1)} gol üretip ${hS.ga.toFixed(1)} yerken, ${fix.teams.away.name} deplasmanda ${aS.gf.toFixed(1)} gol atıp ${aS.ga.toFixed(1)} yiyor; ${pick} seçimi mevcut veriye dayanıyor.`;
  const key = String(GEMINI_API_KEY || '').trim();
  if (!key) return fallback;

  const prompt = [
    'Sen futbol köşe yazarısın. ASLA rakamla oran yazma, "oran", "xG", "Poisson", "model", "algoritma", "olasılık" veya "konsensüs" kelimelerini kullanma.',
    'Sadece verilen gerçek istatistiklere dayanarak 2 cümlelik Türkçe yorum yaz.',
    `Maç: ${fix.teams.home.name} vs ${fix.teams.away.name}`,
    `Seçim: ${pick}`,
    `Ev: form ${hS.formStr || '-'}, GF ${hS.gf.toFixed(2)}, GA ${hS.ga.toFixed(2)}`,
    `Deplasman: form ${aS.formStr || '-'}, GF ${aS.gf.toFixed(2)}, GA ${aS.ga.toFixed(2)}`,
    rec ? `Son maç ortalamaları: korner ${rec.corners}, kart ${rec.cards}, ofsayt ${rec.offsides}` : 'Son maç istatistiği yok'
  ].join('\n');

  const body = { contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.4, maxOutputTokens: 180 } };
  for (const model of await discoverGeminiModels(key)) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify(body)
      });
      if (!res.ok) continue;
      const txt = (await res.json())?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (txt) return cleanEditorialNote(txt, fallback);
    } catch { /* sıradaki model */ }
  }
  return fallback;
}

async function buildPick(fix, cache, oddsCache) {
  const season = fix.league.season || new Date().getUTCFullYear();
  const [hS, aS, hRec, aRec, papiMarkets, hubMarkets] = await Promise.all([
    getRealRates(fix.teams.home.id, fix.league.id, season, true, cache),
    getRealRates(fix.teams.away.id, fix.league.id, season, false, cache),
    getRealRecentStats(fix.teams.home.id, fix.league.id, cache),
    getRealRecentStats(fix.teams.away.id, fix.league.id, cache),
    fetchOddsPapiMarkets(fix),
    fetchStatsHubMarkets(fix)
  ]);

  if (!hS || !aS) {
    console.log(`SKIP_STATS: ${fix.fixture.id} ${fix.teams.home.name} vs ${fix.teams.away.name}`);
    return {
      auto_normal: null,
      auto_score_home: null,
      auto_score_away: null,
      auto_confidence: null,
      auto_note: 'Sezon istatistiği eksik olduğu için otomatik tahmin üretilmedi.'
    };
  }

  if (!oddsCache.has(fix.league.id)) oddsCache.set(fix.league.id, await fetchTheOddsMap(fix.league.id));
  const mergedMarkets = {
    ...(findTheOdds(fix, oddsCache.get(fix.league.id)) || {}),
    ...(papiMarkets || {}),
    ...(hubMarkets || {})
  };

  const { grid, probs } = computePoisson(hS, aS, fix.league.id, hRec, aRec);

  const candidates = Object.entries(mergedMarkets)
    .map(([pick, rawOdd]) => ({ pick, odd: Number(rawOdd), p: probs[pick] ?? null }))
    .filter(({ pick, odd, p }) => {
      if (!Number.isFinite(odd) || odd < MIN_ODD || odd > MAX_ODD) return false;
      if (pick.includes('&') && (odd > 2.20 || p == null || p < 0.45)) return false;
      return true;
    })
    .map(({ pick, odd, p }) => {
      const ev = p != null ? p * odd - 1 : -1;
      return { pick, odd, p, ev };
    })
    .sort((a, b) => b.ev - a.ev);

  if (!candidates.length) {
    console.log(`NO_ODD_BAND: ${fix.fixture.id} markets=${Object.keys(mergedMarkets).length}`);
    return {
      auto_normal: null,
      auto_score_home: grid[0].h,
      auto_score_away: grid[0].a,
      auto_confidence: null,
      auto_note: '1.40 - 2.40 aralığında doğrulanmış piyasa oranı bulunamadı.'
    };
  }

  const best = candidates[0];
  const recAvg = (hRec && aRec)
    ? { corners: +(hRec.corners + aRec.corners).toFixed(1), cards: +(hRec.cards + aRec.cards).toFixed(1), offsides: +(hRec.offsides + aRec.offsides).toFixed(1) }
    : null;

  console.log(`PICK: ${fix.fixture.id} -> ${best.pick} (${best.odd})`);
  return {
    auto_normal: best.pick,
    auto_score_home: grid[0].h,
    auto_score_away: grid[0].a,
    auto_confidence: best.p != null ? clamp(Math.round(best.p * 100), 35, 85) : 55,
    auto_note: await writeNoteOnly(fix, best.pick, hS, aS, recAvg)
  };
}

async function run() {
  const now = Date.now(), nowIso = new Date(now).toISOString();
  const res = await fetch(`https://v3.football.api-sports.io/fixtures?date=${todayTR()}&timezone=Europe/Istanbul`, {
    headers: { 'x-apisports-key': API_FOOTBALL_KEY }
  });
  if (!res.ok) throw new Error(`API-Football HTTP ${res.status}`);
  const all = (await res.json()).response || [];
  const fixtures = all.filter((f) => ALLOWED_LEAGUES.has(Number(f.league?.id)));
  const cache = new Map(), oddsCache = new Map(), delIds = [];
  let saved = 0;

  for (const fix of fixtures) {
    const extId = String(fix.fixture.id);
    const shortStatus = fix.fixture.status?.short || 'NS';
    const done = DONE_STATUSES.has(shortStatus);
    const hG = fix.goals.home, aG = fix.goals.away;
    const score = hG != null && aG != null ? `${hG} - ${aG}` : null;
    const league = fix.league.country ? `${fix.league.country}: ${fix.league.name}` : fix.league.name;

    const { data: ex } = await sb.from('matches').select('id,is_manual,status,manual_normal,won_expires_at').eq('external_id', extId).maybeSingle();
    const pick = ex?.is_manual ? null : await buildPick(fix, cache, oddsCache);
    const activePick = ex?.is_manual && ex?.manual_normal ? ex.manual_normal : (pick?.auto_normal ?? null);

    let status = ex?.status || 'pending';
    let wonExp = ex?.won_expires_at || null;
    if (done && activePick) {
      const won = isWon(activePick, hG, aG);
      status = won ? 'won' : 'lost';
      if (won && !wonExp) wonExp = new Date(now + ONE_DAY_MS).toISOString();
      await sb.from('settlement_ledger').upsert({
        external_id: extId, league, home_team: fix.teams.home.name, away_team: fix.teams.away.name,
        pick: activePick, source: ex?.is_manual ? 'editor' : 'model', actual_score: score,
        status, settled_at: nowIso, match_time: fix.fixture.date
      }, { onConflict: 'external_id' });
    }

    const upsertPayload = {
      external_id: extId, league, league_id: fix.league.id,
      home_team: fix.teams.home.name, away_team: fix.teams.away.name,
      home_code: fix.teams.home.name.slice(0, 3).toUpperCase(), away_code: fix.teams.away.name.slice(0, 3).toUpperCase(),
      home_logo: fix.teams.home.logo || null, away_logo: fix.teams.away.logo || null,
      match_time: fix.fixture.date, match_status: shortStatus, prediction_locked: LOCK_STATUSES.has(shortStatus),
      actual_score: score, status, won_expires_at: wonExp
    };
    if (!ex?.is_manual && pick) Object.assign(upsertPayload, pick);

    const { data: up, error } = await sb.from('matches').upsert(upsertPayload, { onConflict: 'external_id' }).select('id,status').single();

    if (error) {
      console.error('UPSERT_ERR:', extId, error.message, error.details || '');
      continue;
    }
    saved++;
    if (done && up.status === 'lost') delIds.push(up.id);
  }

  const { data: exp } = await sb.from('matches').select('id').eq('status', 'won').not('won_expires_at', 'is', null).lte('won_expires_at', nowIso);
  for (const r of exp || []) delIds.push(r.id);
  const uniq = [...new Set(delIds)];
  if (uniq.length) {
    await sb.from('comments').delete().in('match_id', uniq);
    await sb.from('matches').delete().in('id', uniq);
  }
  console.log(`Tamam: ${all.length} -> ${fixtures.length} mac (kaydedilen: ${saved}), silinen: ${uniq.length}`);
}

run().catch((e) => { console.error(e); process.exit(1); });
