import { createClient } from '@supabase/supabase-js';

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  API_FOOTBALL_KEY,
  STATSHUB_ENDPOINT,
  STATSHUB_TOKEN,
  GEMINI_API_KEY,
  ODDS_API_KEY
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

const HEAVY_HOME_TEAMS = [
  'porto', 'benfica', 'sporting', 'galatasaray', 'fenerbahce', 'besiktas',
  'real madrid', 'barcelona', 'atletico madrid', 'bayern', 'leverkusen', 'dortmund',
  'psg', 'manchester city', 'arsenal', 'liverpool', 'inter', 'napoli', 'ajax', 'psv', 'celtic'
];

const LEAGUE_PROFILE = {
  78:  { pace: 1.24, corners: 10.1, cards: 4.1, offsides: 3.6 },
  88:  { pace: 1.26, corners: 10.5, cards: 3.9, offsides: 3.8 },
  144: { pace: 1.19, corners: 9.9,  cards: 4.4, offsides: 3.5 },
  61:  { pace: 1.08, corners: 9.5,  cards: 4.2, offsides: 3.4 },
  39:  { pace: 1.13, corners: 10.7, cards: 4.0, offsides: 3.7 },
  40:  { pace: 1.06, corners: 10.3, cards: 4.3, offsides: 3.4 },
  71:  { pace: 1.04, corners: 10.0, cards: 5.2, offsides: 3.6 },
  203: { pace: 1.02, corners: 9.7,  cards: 5.0, offsides: 3.5 },
  94:  { pace: 1.02, corners: 9.6,  cards: 4.8, offsides: 3.4 },
  135: { pace: 0.98, corners: 9.4,  cards: 4.7, offsides: 3.9 },
  140: { pace: 0.98, corners: 9.3,  cards: 4.9, offsides: 3.8 },
  307: { pace: 1.18, corners: 9.5,  cards: 4.1, offsides: 3.5 }
};

const VALID_PICKS = [
  'MS 1', 'MS 2', 'MS X',
  '2.5 ÜST', '2.5 ALT', '1.5 ÜST',
  'KG Var', 'KG Yok',
  'Korner 9.5 ÜST', 'Korner 9.5 ALT',
  'Kart 4.5 ÜST', 'Kart 4.5 ALT',
  'Ofsayt 3.5 ÜST', 'Ofsayt 3.5 ALT'
];

const todayTR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const poisson = (k, lam) => {
  let r = Math.exp(-lam);
  for (let i = 1; i <= k; i++) r *= lam / i;
  return r;
};

let cachedModels = null;

function isHeavyHomeMatch(homeName, oddsHeavy) {
  if (oddsHeavy) return true;
  const n = String(homeName || '').toLowerCase().replace(/[^a-z0-9\s]/g, '').trim();
  return HEAVY_HOME_TEAMS.some((t) => n.includes(t));
}

function cleanEditorialNote(raw, fallback) {
  let t = String(raw || '').replace(/\s+/g, ' ').trim();
  t = t
    .replace(/\b(xG|Poisson|algoritma|model(in|i|e)?|olasılık(la|lı)?|simülasyon|konsensüs)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
  if (t.length < 70) return fallback;
  return t.slice(0, 380);
}

function isWon(pick, h, a) {
  if (h == null || a == null) return false;
  const p = String(pick || '').toUpperCase();
  const tot = h + a;
  if (p.includes('KORNER') && p.includes('ALT')) return tot <= 9;
  if (p.includes('KORNER') && p.includes('ÜST')) return tot >= 10;
  if (p.includes('KART') && p.includes('ALT')) return tot <= 4;
  if (p.includes('KART') && p.includes('ÜST')) return tot >= 5;
  if (p.includes('OFSAYT') && p.includes('ALT')) return tot <= 3;
  if (p.includes('OFSAYT') && p.includes('ÜST')) return tot >= 4;
  if (p.includes('KG YOK')) return h === 0 || a === 0;
  if (p.includes('KG VAR') || p.includes('BTTS')) return h > 0 && a > 0;
  if (p.includes('2.5 ALT')) return tot <= 2;
  if (p.includes('2.5 ÜST') || p.includes('2.5 UST')) return tot >= 3;
  if (p.includes('1.5 ÜST') || p.includes('1.5 UST')) return tot >= 2;
  if (p.includes('MS 1')) return h > a;
  if (p.includes('MS X')) return h === a;
  if (p.includes('MS 2')) return a > h;
  return false;
}

function normalizePick(raw) {
  const u = String(raw || '').toUpperCase().replace(/\s+/g, ' ').trim();
  if (u.includes('KORNER') || u.includes('CORNER')) return u.includes('ALT') || u.includes('UNDER') ? 'Korner 9.5 ALT' : 'Korner 9.5 ÜST';
  if (u.includes('KART') || u.includes('CARD')) return u.includes('ALT') || u.includes('UNDER') ? 'Kart 4.5 ALT' : 'Kart 4.5 ÜST';
  if (u.includes('OFSAYT') || u.includes('OFFSIDE')) return u.includes('ALT') || u.includes('UNDER') ? 'Ofsayt 3.5 ALT' : 'Ofsayt 3.5 ÜST';
  if (u.includes('2.5')) return u.includes('ALT') || u.includes('UNDER') ? '2.5 ALT' : '2.5 ÜST';
  if (u.includes('1.5')) return '1.5 ÜST';
  if (u.includes('KG YOK') || u.includes('NO BTTS')) return 'KG Yok';
  if (u.includes('KG') || u.includes('BTTS')) return 'KG Var';
  if (u.includes('MS 1') || u === '1') return 'MS 1';
  if (u.includes('MS 2') || u === '2') return 'MS 2';
  if (u.includes('MS X') || u === 'X') return 'MS X';
  return 'KG Var';
}

function estimatePickOdd(pick, s, consensus) {
  const odds = consensus?.odds || {};
  const p = normalizePick(pick);
  if (p === 'MS 1' && odds.homeOdd) return +odds.homeOdd;
  if (p === 'MS X' && odds.drawOdd) return +odds.drawOdd;
  if (p === 'MS 2' && odds.awayOdd) return +odds.awayOdd;
  if (p === '2.5 ÜST' && odds.over25) return +odds.over25;
  if (p === '2.5 ALT' && odds.under25) return +odds.under25;
  if (p === '1.5 ÜST') return consensus?.heavyHome ? 1.15 : 1.32;
  if (p === 'KG Var') return clamp(+(100 / Math.max(s.pBtts, 18)).toFixed(2), 1.45, 2.65);
  if (p === 'KG Yok') return clamp(+(100 / Math.max(s.pNoBtts, 18)).toFixed(2), 1.42, 2.75);
  if (p.startsWith('Korner')) return 1.72;
  if (p.startsWith('Kart')) return 1.76;
  if (p.startsWith('Ofsayt')) return 1.82;
  return 1.65;
}

function scoreMatchesPick(pick, h, a) {
  const p = normalizePick(pick);
  const tot = h + a;
  if (p === 'MS 1') return h > a;
  if (p === 'MS 2') return a > h;
  if (p === 'MS X') return h === a;
  if (p === '2.5 ÜST') return tot >= 3;
  if (p === '2.5 ALT') return tot <= 2;
  if (p === '1.5 ÜST') return tot >= 2;
  if (p === 'KG Var') return h >= 1 && a >= 1;
  if (p === 'KG Yok') return h === 0 || a === 0;
  return true;
}

function alignScoreToPick(pick, h, a, scoreGrid, lH, lA, pace = 1.0, heavyHome = false, hS = null, aS = null) {
  const p = normalizePick(pick);
  const gap = (hS && aS) ? ((hS.gf - aS.gf) + (aS.ga - hS.ga)) : (lH - lA);
  const dominantHome = heavyHome || gap >= 1.25;
  const dominantAway = gap <= -1.35;

  const sh = clamp(Number.isFinite(+h) ? Math.round(+h) : 1, 0, 6);
  const sa = clamp(Number.isFinite(+a) ? Math.round(+a) : 1, 0, 6);

  if (dominantHome && p !== '2.5 ALT' && p !== 'MS X' && p !== 'MS 2') {
    if (p === 'KG Yok') return gap >= 1.8 ? { h: 4, a: 0 } : { h: 3, a: 0 };
    if (sh - sa >= 2 && sh + sa >= 3) return { h: sh, a: sa };
    return gap >= 1.8 ? { h: 4, a: 1 } : pace >= 1.12 ? { h: 4, a: 0 } : { h: 3, a: 0 };
  }

  if (dominantAway && p !== '2.5 ALT' && p !== 'MS X' && p !== 'MS 1') {
    if (p === 'KG Yok') return gap <= -1.8 ? { h: 0, a: 4 } : { h: 0, a: 3 };
    if (sa - sh >= 2 && sh + sa >= 3) return { h: sh, a: sa };
    return gap <= -1.8 ? { h: 1, a: 4 } : { h: 0, a: 3 };
  }

  if (scoreMatchesPick(p, sh, sa)) return { h: sh, a: sa };

  if (p === '2.5 ALT') return { h: 1, a: 0 };
  if (p === 'KG Yok') return lH >= lA ? { h: 3, a: 0 } : { h: 0, a: 3 };
  if (p === 'MS 1') return pace >= 1.18 ? { h: 3, a: 1 } : { h: 3, a: 0 };
  if (p === 'MS 2') return pace >= 1.18 ? { h: 1, a: 3 } : { h: 0, a: 3 };
  if (p === 'MS X') return pace >= 1.15 ? { h: 2, a: 2 } : { h: 1, a: 1 };
  if (p === '2.5 ÜST') return lH >= lA ? { h: 4, a: 0 } : { h: 0, a: 4 };
  if (p === '1.5 ÜST') return lH >= lA ? { h: 3, a: 0 } : { h: 0, a: 3 };
  if (p === 'KG Var') return pace >= 1.15 ? { h: 3, a: 1 } : { h: 2, a: 1 };

  const fromGrid = scoreGrid.find((s) => scoreMatchesPick(p, s.h, s.a));
  return fromGrid ? { h: fromGrid.h, a: fromGrid.a } : { h: 3, a: 1 };
}

async function fetchStatsHub(fix, ctx) {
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
    if (!d?.normal) return null;
    let pick = normalizePick(d.normal);
    const odd = estimatePickOdd(pick, ctx.s, ctx.consensus);
    if ((ctx.heavyHome && pick === 'MS 1') || odd < MIN_ODD) {
      pick = ctx.allowedForMatch[0] || ctx.ranked[0]?.pick || 'KG Var';
    }
    const aligned = alignScoreToPick(pick, d.score_home, d.score_away, ctx.s.scoreGrid, ctx.s.lH, ctx.s.lA, ctx.s.prof.pace, ctx.heavyHome, ctx.hS, ctx.aS);
    return {
      auto_normal: pick,
      auto_score_home: aligned.h,
      auto_score_away: aligned.a,
      auto_confidence: clamp(+d.confidence || 72, 56, 92),
      auto_note: cleanEditorialNote(d.note, buildFallbackEditorialNote(fix, pick, ctx.s, ctx.hS, ctx.aS, ctx.consensus))
    };
  } catch { return null; }
}

async function fetchApiConsensus(fixtureId) {
  try {
    const res = await fetch(`https://v3.football.api-sports.io/predictions?fixture=${fixtureId}`, {
      headers: { 'x-apisports-key': API_FOOTBALL_KEY }
    });
    if (!res.ok) return null;
    const p = (await res.json())?.response?.[0]?.predictions;
    if (!p) return null;
    const winner = p.winner?.name || '';
    const pct = p.percent || {};
    const underOver = String(p.under_over || '');
    const pick = underOver.includes('+2.5')
      ? '2.5 ÜST'
      : underOver.includes('-2.5')
        ? '2.5 ALT'
        : winner === 'Draw'
          ? 'MS X'
          : winner
            ? (Number(pct.home?.replace('%', '') || 0) >= Number(pct.away?.replace('%', '') || 0) ? 'MS 1' : 'MS 2')
            : null;
    return { source: 'api-predictions', pick };
  } catch { return null; }
}

async function fetchTeamRecentMetrics(teamId, leagueId, prof, cache) {
  const key = `recent:${teamId}:${leagueId}`;
  if (cache.has(key)) return cache.get(key);
  const fallback = { corners: prof.corners / 2, cards: prof.cards / 2, offsides: prof.offsides / 2, hasRealStats: false };
  try {
    const res = await fetch(`https://v3.football.api-sports.io/fixtures?team=${teamId}&league=${leagueId}&last=5&status=FT`, {
      headers: { 'x-apisports-key': API_FOOTBALL_KEY }
    });
    if (!res.ok) return cache.set(key, fallback), fallback;
    const fixtures = (await res.json())?.response || [];
    if (!fixtures.length) return cache.set(key, fallback), fallback;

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
    if (!n) return cache.set(key, fallback), fallback;
    const out = {
      corners: +(cSum / n).toFixed(1),
      cards: +(ySum / n).toFixed(1),
      offsides: +(oSum / n).toFixed(1),
      hasRealStats: true
    };
    return cache.set(key, out), out;
  } catch { return cache.set(key, fallback), fallback; }
}

function matchTeamName(a, b) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const na = norm(a), nb = norm(b);
  return Boolean(na && nb && (na.includes(nb) || nb.includes(na)));
}

async function fetchOddsConsensusMap(leagueId) {
  const map = new Map();
  if (!ODDS_API_KEY) return map;
  const sportByLeague = {
    203: 'soccer_turkey_super_league', 39: 'soccer_epl', 88: 'soccer_netherlands_eredivisie',
    144: 'soccer_belgium_first_div', 61: 'soccer_france_ligue_one', 94: 'soccer_portugal_primeira_liga',
    135: 'soccer_italy_serie_a', 78: 'soccer_germany_bundesliga', 140: 'soccer_spain_la_liga',
    71: 'soccer_brazil_campeonato', 40: 'soccer_efl_champ', 307: 'soccer_saudi_arabia_pro_league'
  };
  const sport = sportByLeague[Number(leagueId)];
  if (!sport) return map;
  try {
    const res = await fetch(`https://api.the-odds-api.com/v4/sports/${sport}/odds?apiKey=${ODDS_API_KEY}&regions=eu&markets=h2h,totals`);
    if (!res.ok) return map;
    const events = await res.json();
    for (const ev of events || []) {
      const h2h = ev.bookmakers?.[0]?.markets?.find((m) => m.key === 'h2h')?.outcomes || [];
      const totals = ev.bookmakers?.[0]?.markets?.find((m) => m.key === 'totals')?.outcomes || [];
      const homeOdd = h2h.find((o) => o.name === ev.home_team)?.price ?? null;
      const drawOdd = h2h.find((o) => o.name === 'Draw')?.price ?? null;
      const awayOdd = h2h.find((o) => o.name === ev.away_team)?.price ?? null;
      const over25 = totals.find((o) => o.name === 'Over' && Number(o.point) === 2.5)?.price ?? null;
      const under25 = totals.find((o) => o.name === 'Under' && Number(o.point) === 2.5)?.price ?? null;

      const heavyHome = (!homeOdd && awayOdd && awayOdd >= 8.5) || (homeOdd && awayOdd && awayOdd / homeOdd >= 6.5);
      let marketPick = null;
      if (over25 && over25 >= MIN_ODD && over25 <= 1.85) marketPick = '2.5 ÜST';
      else if (under25 && under25 >= MIN_ODD && under25 <= 1.90) marketPick = '2.5 ALT';
      else if (homeOdd && homeOdd >= MIN_ODD && homeOdd <= 1.95) marketPick = 'MS 1';
      else if (awayOdd && awayOdd >= MIN_ODD && awayOdd <= 2.05) marketPick = 'MS 2';
      else if (drawOdd && drawOdd >= MIN_ODD && drawOdd <= 3.40) marketPick = 'MS X';

      map.set(`${ev.home_team}__${ev.away_team}`, {
        source: 'odds-api',
        pick: marketPick,
        heavyHome,
        odds: { homeOdd, drawOdd, awayOdd, over25, under25 }
      });
    }
  } catch { /* sessiz geç */ }
  return map;
}

async function getRates(teamId, leagueId, season, isHome, cache) {
  const key = `${teamId}:${leagueId}:${season}:${isHome ? 'H' : 'A'}`;
  if (cache.has(key)) return cache.get(key);
  const hash = Math.abs((teamId * 31 + leagueId * 17) % 97) / 97;
  const fallback = {
    gf: isHome ? 1.05 + hash * 1.15 : 0.75 + hash * 1.05,
    ga: isHome ? 0.70 + (1 - hash) * 0.95 : 0.95 + (1 - hash) * 1.15,
    form: 0.32 + hash * 0.52,
    formStr: ''
  };
  try {
    const res = await fetch(`https://v3.football.api-sports.io/teams/statistics?team=${teamId}&league=${leagueId}&season=${season}`, {
      headers: { 'x-apisports-key': API_FOOTBALL_KEY }
    });
    const r = res.ok ? (await res.json())?.response : null;
    const side = isHome ? 'home' : 'away';
    const played = Number(r?.fixtures?.played?.[side] || 0);
    if (!played) return cache.set(key, fallback), fallback;
    const gf = clamp(Number(r.goals?.for?.total?.[side] || 0) / played, 0.3, 3.6);
    const ga = clamp(Number(r.goals?.against?.total?.[side] || 0) / played, 0.3, 3.4);
    const formStr = String(r.form || '').slice(-5);
    const pts = [...formStr].reduce((s, c) => s + (c === 'W' ? 3 : c === 'D' ? 1 : 0), 0);
    const rate = { gf, ga, form: formStr.length ? pts / (formStr.length * 3) : fallback.form, formStr };
    return cache.set(key, rate), rate;
  } catch { return cache.set(key, fallback), fallback; }
}

function computePoissonSummary(hS, aS, hRec, aRec, leagueId) {
  const prof = LEAGUE_PROFILE[Number(leagueId)] || { pace: 1.02, corners: 9.8, cards: 4.5, offsides: 3.5 };
  const lH = clamp((hS.gf * 0.58 + aS.ga * 0.42) * prof.pace * (1.05 + (hS.form - 0.5) * 0.18), 0.4, 4.2);
  const lA = clamp((aS.gf * 0.58 + hS.ga * 0.42) * prof.pace * (0.95 + (aS.form - 0.5) * 0.18), 0.3, 3.6);
  let p1 = 0, pX = 0, p2 = 0, pO25 = 0, pBtts = 0;
  const scoreGrid = [];
  for (let h = 0; h <= 6; h++) {
    const ph = poisson(h, lH);
    for (let a = 0; a <= 6; a++) {
      const p = ph * poisson(a, lA);
      if (h > a) p1 += p; else if (h === a) pX += p; else p2 += p;
      if (h + a >= 3) pO25 += p;
      if (h >= 1 && a >= 1) pBtts += p;
      scoreGrid.push({ h, a, p });
    }
  }
  scoreGrid.sort((x, y) => y.p - x.p);
  return {
    prof, lH, lA, scoreGrid,
    estCorners: +(hRec.corners + aRec.corners).toFixed(1),
    estCards: +(hRec.cards + aRec.cards).toFixed(1),
    estOffsides: +(hRec.offsides + aRec.offsides).toFixed(1),
    hasRealStats: hRec.hasRealStats && aRec.hasRealStats,
    p1: Math.round(p1 * 100), pX: Math.round(pX * 100), p2: Math.round(p2 * 100),
    pO25: Math.round(pO25 * 100), pU25: Math.round((1 - pO25) * 100),
    pBtts: Math.round(pBtts * 100), pNoBtts: Math.round((1 - pBtts) * 100)
  };
}

function findOddsForMatch(fix, oddsMap) {
  for (const [k, v] of oddsMap.entries()) {
    const [oh, oa] = k.split('__');
    if (matchTeamName(fix.teams.home.name, oh) && matchTeamName(fix.teams.away.name, oa)) return v;
  }
  return null;
}

function isTextCapableFlash(name) {
  const n = name.toLowerCase();
  return n.includes('flash') && !/(tts|audio|image|live|native-audio|embedding|veo|imagen)/.test(n);
}

async function discoverGeminiModels(key) {
  if (cachedModels) return cachedModels;
  const preferred = ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-flash-latest', 'gemini-3-flash-preview'];
  try {
    let res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', { headers: { 'x-goog-api-key': key } });
    if (!res.ok) res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`);
    if (!res.ok) return (cachedModels = preferred);
    const data = await res.json();
    const discovered = (data?.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(isTextCapableFlash);
    cachedModels = [...new Set([...preferred, ...discovered])].slice(0, 4);
    return cachedModels;
  } catch { return (cachedModels = preferred); }
}

async function callGeminiModel(model, body, key) {
  const baseUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 16000);
  try {
    let res = await fetch(baseUrl, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body), signal: ctrl.signal
    });
    if (!res.ok && (res.status === 400 || res.status === 401 || res.status === 403)) {
      res = await fetch(`${baseUrl}?key=${encodeURIComponent(key)}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: ctrl.signal
      });
    }
    return res;
  } finally { clearTimeout(timer); }
}

function getEligiblePicks(s, consensus) {
  const isHeavy = Boolean(consensus?.heavyHome);
  const base = s.hasRealStats
    ? VALID_PICKS
    : VALID_PICKS.filter((p) => !p.includes('Korner') && !p.includes('Kart') && !p.includes('Ofsayt'));
  const filtered = base.filter((p) => {
    if (p === '1.5 ÜST') return false;
    if (isHeavy && p === 'MS 1') return false;
    return estimatePickOdd(p, s, consensus) >= MIN_ODD;
  });
  return filtered.length ? filtered : ['KG Var', '2.5 ALT', 'MS X'];
}

function rankDataDrivenCandidates(s, consensus) {
  const isHeavy = Boolean(consensus?.heavyHome);
  const eligible = new Set(getEligiblePicks(s, consensus));
  const rawList = [
    { pick: 'MS 1', score: s.p1 + (consensus?.pick === 'MS 1' ? 12 : 0) },
    { pick: 'MS 2', score: s.p2 + (consensus?.pick === 'MS 2' ? 12 : 0) },
    { pick: 'MS X', score: s.pX + (consensus?.pick === 'MS X' ? 12 : 0) },
    { pick: '2.5 ÜST', score: s.pO25 + (isHeavy ? 18 : 0) + (consensus?.pick === '2.5 ÜST' ? 10 : 0) },
    { pick: '2.5 ALT', score: s.pU25 + (consensus?.pick === '2.5 ALT' ? 10 : 0) },
    { pick: 'KG Var', score: s.pBtts + (isHeavy ? 10 : 0) },
    { pick: 'KG Yok', score: s.pNoBtts + (isHeavy ? 12 : 0) },
    { pick: 'Korner 9.5 ÜST', score: clamp(50 + (s.estCorners - 9.5) * 8 + (isHeavy ? 14 : 0), 35, 90) },
    { pick: 'Korner 9.5 ALT', score: clamp(50 + (9.5 - s.estCorners) * 8, 35, 82) },
    { pick: 'Kart 4.5 ÜST', score: clamp(50 + (s.estCards - 4.5) * 10, 35, 82) },
    { pick: 'Kart 4.5 ALT', score: clamp(50 + (4.5 - s.estCards) * 10 + (isHeavy ? 8 : 0), 35, 84) },
    { pick: 'Ofsayt 3.5 ÜST', score: clamp(50 + (s.estOffsides - 3.5) * 11 + (isHeavy ? 12 : 0), 35, 88) },
    { pick: 'Ofsayt 3.5 ALT', score: clamp(50 + (3.5 - s.estOffsides) * 11, 35, 82) }
  ];
  const filtered = rawList.filter((x) => eligible.has(x.pick)).sort((a, b) => b.score - a.score);
  return filtered.length ? filtered : [{ pick: 'KG Var', score: 65 }];
}

function buildFallbackEditorialNote(fix, pick, s, hS, aS, consensus) {
  const h = fix.teams.home.name, a = fix.teams.away.name;
  const hAvg = hS.gf.toFixed(1), aAvg = aS.gf.toFixed(1);
  const hGa = hS.ga.toFixed(1), aGa = aS.ga.toFixed(1);
  const hForm = hS.formStr ? ` (${hS.formStr})` : '';
  const aForm = aS.formStr ? ` (${aS.formStr})` : '';
  const odd = estimatePickOdd(pick, s, consensus).toFixed(2);

  if (consensus?.heavyHome) {
    return `${h} galibiyeti piyasa tarafından zaten düşük orana çekilmiş durumda; bu yüzden 1.40 üstü değer arayan bültende ${pick} (~${odd} oran) tercih ediliyor. ${h} iç sahada ${hAvg} gol üretirken ${a} savunması ${aGa} gol yeme ortalamasıyla oyunun yönünü belirleyecek.`;
  }
  if (pick.includes('Korner')) {
    return `${h}${hForm} ve ${a}${aForm} maçında kenar trafiği ve duran toplar öne çıkıyor; 1.40 üstü barajını aşan ${pick} (~${odd} oran) son haftaların korner temposuna uyuyor.`;
  }
  if (pick.includes('Kart')) {
    return `Orta saha sertliği ve ikili mücadele temposu hakem kararlarını öne çıkarıyor; ${pick} (~${odd} oran) seçeneği mevcut dengeye göre değer taşıyor.`;
  }
  if (pick.includes('Ofsayt')) {
    return `${h} ön alan baskısı ile ${a} savunma çizgisinin zamanlaması arasında ${pick} (~${odd} oran) çizgisi maç temposuna uygun duruyor.`;
  }
  if (pick === '2.5 ALT') {
    return `${h} iç sahada ${hGa} gol yerken ${a}${aForm} deplasmanda ${aAvg} gol ortalamasında kalıyor; 1.40 üstü bandındaki ${pick} (~${odd} oran) temkinli başlangıçta mantıklı.`;
  }
  if (pick === 'KG Yok') {
    return `${h} savunmasının iç sahada ${hGa} gol yemesi ve ${a} hücumunun ${aAvg} ortalamada kalması tek taraflı senaryoyu güçlendiriyor; ${pick} (~${odd} oran) öne çıkıyor.`;
  }
  return `${h}${hForm} iç sahada ${hAvg} gol üretirken ${a}${aForm} deplasmanda ${aGa} gol yeme ortalamasıyla sahaya çıkıyor; 1.40 üstü hedefinde ${pick} (~${odd} oran) tercih ediliyor.`;
}

async function analyzeWithConsensusAndGemini(fix, s, hS, aS, consensus, pickCounts, allowedForMatch) {
  const key = String(GEMINI_API_KEY || '').trim();
  if (!key) return null;
  const ranked = rankDataDrivenCandidates(s, consensus);

  const prompt = [
    'Sen deneyimli bir futbol köşe yazarısın. ASLA "xG", "Poisson", "model", "algoritma", "olasılık" veya "konsensüs" kelimelerini kullanma.',
    'Sadece 1.40 ve üzeri orana sahip seçimlere odaklan; takım formunu, iç saha/deplasman gol-yeme ortalamalarını ve piyasa değerini anlatan 2-3 cümlelik (180-340 karakter) Türkçe analiz yaz.',
    `Maç: ${fix.teams.home.name} vs ${fix.teams.away.name} (${fix.league.country}: ${fix.league.name})`,
    `Ev Sahibi: form ${hS.formStr || Math.round(hS.form * 100) + '%'}, gol ${hS.gf.toFixed(1)}, yediği ${hS.ga.toFixed(1)}`,
    `Deplasman: form ${aS.formStr || Math.round(aS.form * 100) + '%'}, gol ${aS.gf.toFixed(1)}, yediği ${aS.ga.toFixed(1)}`,
    `Piyasa notu: ${consensus?.heavyHome ? `${fix.teams.home.name} ezici favori (MS 1 ve 1.40 altı seçimleri ele; skor 3-0, 4-0 veya 4-1 olabilir)` : (consensus?.pick || 'dengeli')}`,
    `Öne çıkan 1.40+ aday: ${ranked[0].pick}`,
    `Kullanılabilir seçimler: ${allowedForMatch.join(', ')}`,
    'Sadece JSON döndür: {"normal":"...","score_home":0,"score_away":0,"confidence":70,"note":"..."}'
  ].join('\n');

  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.72, maxOutputTokens: 450 }
  };

  for (const model of await discoverGeminiModels(key)) {
    try {
      const res = await callGeminiModel(model, body, key);
      if (!res.ok) continue;
      const parsed = JSON.parse((await res.json())?.candidates?.[0]?.content?.parts?.[0]?.text || '{}');
      if (!parsed?.normal) continue;

      let pick = normalizePick(parsed.normal);
      if (!allowedForMatch.includes(pick) || estimatePickOdd(pick, s, consensus) < MIN_ODD) {
        pick = ranked[0].pick;
      }
      if ((pickCounts.get(pick) || 0) >= 2) {
        const alt = ranked.find((r) => allowedForMatch.includes(r.pick) && (pickCounts.get(r.pick) || 0) < 2 && r.score >= ranked[0].score - 12);
        if (alt) pick = alt.pick;
      }

      const aligned = alignScoreToPick(pick, parsed.score_home, parsed.score_away, s.scoreGrid, s.lH, s.lA, s.prof.pace, Boolean(consensus?.heavyHome), hS, aS);
      const confBase = consensus?.heavyHome ? Math.max(Number(parsed.confidence ?? 74), 74) : Number(parsed.confidence ?? 68);
      return {
        auto_normal: pick,
        auto_score_home: aligned.h,
        auto_score_away: aligned.a,
        auto_confidence: clamp(confBase, 56, 92),
        auto_note: cleanEditorialNote(parsed.note, buildFallbackEditorialNote(fix, pick, s, hS, aS, consensus))
      };
    } catch { /* sıradaki model */ }
  }
  return null;
}

async function buildPick(fix, cache, oddsCache, pickCounts) {
  const season = fix.league.season || new Date().getUTCFullYear();
  const prof = LEAGUE_PROFILE[Number(fix.league.id)] || { pace: 1.02, corners: 9.8, cards: 4.5, offsides: 3.5 };
  const [hS, aS, hRec, aRec, apiPred] = await Promise.all([
    getRates(fix.teams.home.id, fix.league.id, season, true, cache),
    getRates(fix.teams.away.id, fix.league.id, season, false, cache),
    fetchTeamRecentMetrics(fix.teams.home.id, fix.league.id, prof, cache),
    fetchTeamRecentMetrics(fix.teams.away.id, fix.league.id, prof, cache),
    fetchApiConsensus(fix.fixture.id)
  ]);

  if (!oddsCache.has(fix.league.id)) oddsCache.set(fix.league.id, await fetchOddsConsensusMap(fix.league.id));
  const oddsConsensus = findOddsForMatch(fix, oddsCache.get(fix.league.id));
  const heavyHome = isHeavyHomeMatch(fix.teams.home.name, oddsConsensus?.heavyHome);
  const consensus = {
    api_predictions: apiPred,
    odds_market: oddsConsensus,
    odds: oddsConsensus?.odds || {},
    heavyHome,
    pick: oddsConsensus?.pick || apiPred?.pick || null
  };

  const s = computePoissonSummary(hS, aS, hRec, aRec, fix.league.id);
  const allowedForMatch = getEligiblePicks(s, consensus);
  const ranked = rankDataDrivenCandidates(s, consensus);

  const hub = await fetchStatsHub(fix, { heavyHome, ranked, allowedForMatch, s, hS, aS, consensus });
  if (hub) return hub;

  const ai = await analyzeWithConsensusAndGemini(fix, s, hS, aS, consensus, pickCounts, allowedForMatch);
  if (ai) {
    pickCounts.set(ai.auto_normal, (pickCounts.get(ai.auto_normal) || 0) + 1);
    console.log(`[AI+ED] ${fix.teams.home.name} - ${fix.teams.away.name} => ${ai.auto_normal} (${ai.auto_score_home}-${ai.auto_score_away})`);
    return ai;
  }

  const pick = ranked[0].pick;
  pickCounts.set(pick, (pickCounts.get(pick) || 0) + 1);
  const aligned = alignScoreToPick(pick, s.scoreGrid[0]?.h, s.scoreGrid[0]?.a, s.scoreGrid, s.lH, s.lA, s.prof.pace, heavyHome, hS, aS);
  return {
    auto_normal: pick,
    auto_score_home: aligned.h,
    auto_score_away: aligned.a,
    auto_confidence: clamp(heavyHome ? 78 : Math.round(ranked[0].score), 56, 90),
    auto_note: buildFallbackEditorialNote(fix, pick, s, hS, aS, consensus)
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
  const cache = new Map(), oddsCache = new Map(), pickCounts = new Map(), delIds = [];

  for (const fix of fixtures) {
    const extId = String(fix.fixture.id);
    const shortStatus = fix.fixture.status?.short || 'NS';
    const done = DONE_STATUSES.has(shortStatus);
    const hG = fix.goals.home, aG = fix.goals.away;
    const score = hG != null && aG != null ? `${hG} - ${aG}` : null;
    const league = fix.league.country ? `${fix.league.country}: ${fix.league.name}` : fix.league.name;

    const { data: ex } = await sb.from('matches').select('id,is_manual,status,manual_normal,auto_normal,won_expires_at').eq('external_id', extId).maybeSingle();
    const pick = ex?.is_manual ? null : await buildPick(fix, cache, oddsCache, pickCounts);
    const activePick = ex?.is_manual && ex?.manual_normal ? ex.manual_normal : (pick?.auto_normal || ex?.auto_normal || 'KG Var');

    let status = ex?.status || 'pending';
    let wonExp = ex?.won_expires_at || null;
    if (done) {
      const won = isWon(activePick, hG, aG);
      status = won ? 'won' : 'lost';
      if (won && !wonExp) wonExp = new Date(now + ONE_DAY_MS).toISOString();
      await sb.from('settlement_ledger').upsert({
        external_id: extId, league, home_team: fix.teams.home.name, away_team: fix.teams.away.name,
        pick: activePick, source: ex?.is_manual ? 'editor' : 'model', actual_score: score,
        status, settled_at: nowIso, match_time: fix.fixture.date
      }, { onConflict: 'external_id' });
    }

    const { data: up, error } = await sb.from('matches').upsert({
      external_id: extId, league, league_id: fix.league.id,
      home_team: fix.teams.home.name, away_team: fix.teams.away.name,
      home_code: fix.teams.home.name.slice(0, 3).toUpperCase(), away_code: fix.teams.away.name.slice(0, 3).toUpperCase(),
      home_logo: fix.teams.home.logo || null, away_logo: fix.teams.away.logo || null,
      match_time: fix.fixture.date, match_status: shortStatus, prediction_locked: LOCK_STATUSES.has(shortStatus),
      actual_score: score, status, won_expires_at: wonExp, ...(pick || {})
    }, { onConflict: 'external_id' }).select('id,status').single();

    if (!error && done && up.status === 'lost') delIds.push(up.id);
  }

  const { data: exp } = await sb.from('matches').select('id').eq('status', 'won').not('won_expires_at', 'is', null).lte('won_expires_at', nowIso);
  for (const r of exp || []) delIds.push(r.id);
  const uniq = [...new Set(delIds)];
  if (uniq.length) {
    await sb.from('comments').delete().in('match_id', uniq);
    await sb.from('matches').delete().in('id', uniq);
  }
  console.log(`Tamam: ${all.length} -> ${fixtures.length} mac, silinen: ${uniq.length}`);
}

run().catch((e) => { console.error(e); process.exit(1); });
