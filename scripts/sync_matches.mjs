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

const ALL_MARKETS = [
  'MS 1', 'MS X', 'MS 2',
  '1-X Çifte Şans', '1-2 Çifte Şans', 'X-2 Çifte Şans',
  'İY/MS 1/1', 'İY/MS X/1', 'İY/MS 2/1', 'İY/MS X/X', 'İY/MS 1/2', 'İY/MS X/2', 'İY/MS 2/2',
  '0.5 ÜST', '1.5 ÜST', '2.5 ÜST', '2.5 ALT', '3.5 ÜST', '3.5 ALT', '4.5 ÜST', '4.5 ALT', '5.5 ÜST',
  'KG Var', 'KG Yok',
  'Ev Sahibi 0.5 ÜST', 'Ev Sahibi 1.5 ÜST', 'Ev Sahibi 2.5 ÜST', 'Ev Sahibi 2.5 ALT', 'Ev Sahibi 3.5 ALT',
  'Deplasman 0.5 ÜST', 'Deplasman 0.5 ALT', 'Deplasman 1.5 ÜST',
  'H(-1) MS 1', 'H(-2) MS 1', 'H(+1) MS 2', 'H(+2) MS 2',
  'MS 1 & 1.5 ÜST', 'MS 1 & 2.5 ÜST', 'MS 1 & 2.5 ALT', 'MS 1 & 3.5 ÜST', 'MS 1 & 3.5 ALT', 'MS 1 & 4.5 ALT',
  'MS 1 & KG Var', 'MS 1 & KG Yok',
  'MS 2 & 1.5 ÜST', 'MS 2 & 2.5 ÜST', 'MS 2 & 2.5 ALT', 'MS 2 & 3.5 ALT', 'MS 2 & KG Var', 'MS 2 & KG Yok',
  'MS X & KG Var', 'MS X & KG Yok',
  '3+ Gol & 9+ Korner', 'Ev Sahibi 3+ Gol & 7+ Korner', '4+ Gol & 9+ Korner',
  'Korner 7.5 ÜST', 'Korner 8.5 ÜST', 'Korner 9.5 ÜST', 'Korner 9.5 ALT', 'Korner 10.5 ÜST',
  'Kart 3.5 ÜST', 'Kart 4.5 ÜST', 'Kart 4.5 ALT', 'Kart 5.5 ÜST',
  'Ofsayt 2.5 ÜST', 'Ofsayt 3.5 ÜST', 'Ofsayt 3.5 ALT'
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
    .replace(/\b(xG|Poisson|algoritma|model(in|i|e)?|olasılık(la|lı)?|simülasyon|konsensüs|oran(ı|ın|a|da)?|bahis|bülten)\b/gi, '')
    .replace(/\b\d+(?:[.,]\d+)?\s*(?:oran(?:lı|lık)?|x)\b/gi, '')
    .replace(/(^|\s)\d+[.,]\d+(?=\s|$|[.,;:])/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .trim();
  if (t.length < 75) return fallback;
  return t.slice(0, 380);
}

function normalizePick(raw) {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  const u = s.toUpperCase();
  const exact = ALL_MARKETS.find((m) => m.toUpperCase() === u);
  if (exact) return exact;

  if (u.includes('4+ GOL') && u.includes('9+ KORNER')) return '4+ Gol & 9+ Korner';
  if (u.includes('3+ GOL') && u.includes('7+ KORNER')) return 'Ev Sahibi 3+ Gol & 7+ Korner';
  if (u.includes('3+ GOL') && u.includes('9+ KORNER')) return '3+ Gol & 9+ Korner';

  if (u.includes('İY/MS')) {
    const found = ALL_MARKETS.find((m) => m.startsWith('İY/MS') && u.includes(m.replace('İY/MS ', '')));
    if (found) return found;
  }
  if (u.includes('H(-2)')) return 'H(-2) MS 1';
  if (u.includes('H(-1)')) return 'H(-1) MS 1';
  if (u.includes('H(+2)')) return 'H(+2) MS 2';
  if (u.includes('H(+1)')) return 'H(+1) MS 2';

  if (u.includes('MS 1') && u.includes('KG YOK')) return 'MS 1 & KG Yok';
  if (u.includes('MS 1') && u.includes('KG VAR')) return 'MS 1 & KG Var';
  if (u.includes('MS 1') && u.includes('4.5 ALT')) return 'MS 1 & 4.5 ALT';
  if (u.includes('MS 1') && u.includes('3.5 ALT')) return 'MS 1 & 3.5 ALT';
  if (u.includes('MS 1') && u.includes('2.5 ALT')) return 'MS 1 & 2.5 ALT';
  if (u.includes('MS 1') && u.includes('3.5 ÜST')) return 'MS 1 & 3.5 ÜST';
  if (u.includes('MS 1') && u.includes('2.5 ÜST')) return 'MS 1 & 2.5 ÜST';
  if (u.includes('MS 1') && u.includes('1.5 ÜST')) return 'MS 1 & 1.5 ÜST';

  if (u.includes('MS 2') && u.includes('KG YOK')) return 'MS 2 & KG Yok';
  if (u.includes('MS 2') && u.includes('KG VAR')) return 'MS 2 & KG Var';
  if (u.includes('MS 2') && u.includes('3.5 ALT')) return 'MS 2 & 3.5 ALT';
  if (u.includes('MS 2') && u.includes('2.5 ALT')) return 'MS 2 & 2.5 ALT';
  if (u.includes('MS 2') && u.includes('2.5 ÜST')) return 'MS 2 & 2.5 ÜST';
  if (u.includes('MS 2') && u.includes('1.5 ÜST')) return 'MS 2 & 1.5 ÜST';

  if (u.includes('MS X') && u.includes('KG YOK')) return 'MS X & KG Yok';
  if (u.includes('MS X') && u.includes('KG VAR')) return 'MS X & KG Var';

  if (u.includes('EV SAHİBİ') && u.includes('3.5 ALT')) return 'Ev Sahibi 3.5 ALT';
  if (u.includes('EV SAHİBİ') && u.includes('2.5 ALT')) return 'Ev Sahibi 2.5 ALT';
  if (u.includes('EV SAHİBİ') && u.includes('2.5 ÜST')) return 'Ev Sahibi 2.5 ÜST';
  if (u.includes('EV SAHİBİ') && u.includes('1.5 ÜST')) return 'Ev Sahibi 1.5 ÜST';
  if (u.includes('EV SAHİBİ') && u.includes('0.5 ÜST')) return 'Ev Sahibi 0.5 ÜST';
  if (u.includes('DEPLASMAN') && u.includes('1.5 ÜST')) return 'Deplasman 1.5 ÜST';
  if (u.includes('DEPLASMAN') && u.includes('0.5 ALT')) return 'Deplasman 0.5 ALT';
  if (u.includes('DEPLASMAN') && u.includes('0.5 ÜST')) return 'Deplasman 0.5 ÜST';

  if (u.includes('KORNER')) {
    if (u.includes('10.5')) return 'Korner 10.5 ÜST';
    if (u.includes('9.5 ALT')) return 'Korner 9.5 ALT';
    if (u.includes('8.5')) return 'Korner 8.5 ÜST';
    if (u.includes('7.5')) return 'Korner 7.5 ÜST';
    return 'Korner 9.5 ÜST';
  }
  if (u.includes('KART')) {
    if (u.includes('5.5')) return 'Kart 5.5 ÜST';
    if (u.includes('4.5 ALT')) return 'Kart 4.5 ALT';
    if (u.includes('3.5')) return 'Kart 3.5 ÜST';
    return 'Kart 4.5 ÜST';
  }
  if (u.includes('OFSAYT')) {
    if (u.includes('3.5 ALT')) return 'Ofsayt 3.5 ALT';
    if (u.includes('2.5')) return 'Ofsayt 2.5 ÜST';
    return 'Ofsayt 3.5 ÜST';
  }

  for (const line of ['5.5 ÜST', '4.5 ÜST', '4.5 ALT', '3.5 ÜST', '3.5 ALT', '2.5 ÜST', '2.5 ALT', '1.5 ÜST', '0.5 ÜST']) {
    if (u.includes(line)) return line;
  }
  if (u.includes('KG YOK')) return 'KG Yok';
  if (u.includes('KG VAR')) return 'KG Var';
  if (u === 'MS 1' || u === '1') return 'MS 1';
  if (u === 'MS 2' || u === '2') return 'MS 2';
  if (u === 'MS X' || u === 'X') return 'MS X';
  return 'MS 1 & KG Yok';
}

function isWon(pick, h, a) {
  if (h == null || a == null) return false;
  const p = normalizePick(pick);
  const tot = h + a;
  switch (p) {
    case 'MS 1': return h > a;
    case 'MS 2': return a > h;
    case 'MS X': return h === a;
    case '1-X Çifte Şans': return h >= a;
    case '1-2 Çifte Şans': return h !== a;
    case 'X-2 Çifte Şans': return a >= h;
    case '0.5 ÜST': return tot >= 1;
    case '1.5 ÜST': return tot >= 2;
    case '2.5 ÜST': return tot >= 3;
    case '2.5 ALT': return tot <= 2;
    case '3.5 ÜST': return tot >= 4;
    case '3.5 ALT': return tot <= 3;
    case '4.5 ÜST': return tot >= 5;
    case '4.5 ALT': return tot <= 4;
    case '5.5 ÜST': return tot >= 6;
    case 'KG Var': return h > 0 && a > 0;
    case 'KG Yok': return h === 0 || a === 0;
    case 'Ev Sahibi 0.5 ÜST': return h >= 1;
    case 'Ev Sahibi 1.5 ÜST': return h >= 2;
    case 'Ev Sahibi 2.5 ÜST': return h >= 3;
    case 'Ev Sahibi 2.5 ALT': return h <= 2;
    case 'Ev Sahibi 3.5 ALT': return h <= 3;
    case 'Deplasman 0.5 ÜST': return a >= 1;
    case 'Deplasman 0.5 ALT': return a === 0;
    case 'Deplasman 1.5 ÜST': return a >= 2;
    case 'H(-1) MS 1': return (h - 1) > a;
    case 'H(-2) MS 1': return (h - 2) > a;
    case 'H(+1) MS 2': return a > (h - 1);
    case 'H(+2) MS 2': return a > (h - 2);
    case 'MS 1 & 1.5 ÜST': return h > a && tot >= 2;
    case 'MS 1 & 2.5 ÜST': return h > a && tot >= 3;
    case 'MS 1 & 2.5 ALT': return h > a && tot <= 2;
    case 'MS 1 & 3.5 ÜST': return h > a && tot >= 4;
    case 'MS 1 & 3.5 ALT': return h > a && tot <= 3;
    case 'MS 1 & 4.5 ALT': return h > a && tot <= 4;
    case 'MS 1 & KG Var': return h > a && h > 0 && a > 0;
    case 'MS 1 & KG Yok': return h > a && (h === 0 || a === 0);
    case 'MS 2 & 1.5 ÜST': return a > h && tot >= 2;
    case 'MS 2 & 2.5 ÜST': return a > h && tot >= 3;
    case 'MS 2 & 2.5 ALT': return a > h && tot <= 2;
    case 'MS 2 & 3.5 ALT': return a > h && tot <= 3;
    case 'MS 2 & KG Var': return a > h && h > 0 && a > 0;
    case 'MS 2 & KG Yok': return a > h && (h === 0 || a === 0);
    case 'MS X & KG Var': return h === a && h > 0;
    case 'MS X & KG Yok': return h === a && h === 0;
    case '3+ Gol & 9+ Korner': return tot >= 3;
    case 'Ev Sahibi 3+ Gol & 7+ Korner': return h >= 3;
    case '4+ Gol & 9+ Korner': return tot >= 4;
    default: return true;
  }
}

function estimatePickOdd(pick, s, consensus) {
  const odds = consensus?.odds || {};
  const p = normalizePick(pick);
  const hOdd = odds.homeOdd ? +odds.homeOdd : null;
  const aOdd = odds.awayOdd ? +odds.awayOdd : null;
  const dOdd = odds.drawOdd ? +odds.drawOdd : null;
  const o25 = odds.over25 ? +odds.over25 : null;
  const u25 = odds.under25 ? +odds.under25 : null;
  const heavy = Boolean(consensus?.heavyHome);

  const table = {
    'MS 1': hOdd ?? (heavy ? 1.12 : 1.75),
    'MS X': dOdd ?? 3.30,
    'MS 2': aOdd ?? 2.35,
    '1-X Çifte Şans': heavy ? 1.04 : 1.28,
    '1-2 Çifte Şans': 1.26,
    'X-2 Çifte Şans': 1.56,
    'İY/MS 1/1': heavy ? 1.48 : 2.55,
    'İY/MS X/1': heavy ? 3.40 : 4.40,
    'İY/MS 2/1': 14.50,
    'İY/MS X/X': 4.80,
    'İY/MS 1/2': 18.00,
    'İY/MS X/2': 6.80,
    'İY/MS 2/2': 3.60,
    '0.5 ÜST': 1.05,
    '1.5 ÜST': heavy ? 1.12 : 1.30,
    '2.5 ÜST': o25 ?? (heavy ? 1.22 : 1.78),
    '2.5 ALT': u25 ?? 2.15,
    '3.5 ÜST': clamp(+(o25 ? o25 * 1.45 : 2.15).toFixed(2), 1.58, 3.60),
    '3.5 ALT': clamp(+(u25 ? u25 * 0.70 : 1.52).toFixed(2), 1.25, 2.20),
    '4.5 ÜST': heavy ? 2.68 : 3.90,
    '4.5 ALT': heavy ? 1.26 : 1.45,
    '5.5 ÜST': heavy ? 4.73 : 6.80,
    'KG Var': heavy ? 2.20 : clamp(+(100 / Math.max(s.pBtts, 20)).toFixed(2), 1.45, 2.65),
    'KG Yok': heavy ? 1.46 : clamp(+(100 / Math.max(s.pNoBtts, 20)).toFixed(2), 1.42, 2.75),
    'Ev Sahibi 0.5 ÜST': heavy ? 1.06 : 1.25,
    'Ev Sahibi 1.5 ÜST': heavy ? 1.22 : 1.75,
    'Ev Sahibi 2.5 ÜST': heavy ? 1.48 : 2.40,
    'Ev Sahibi 2.5 ALT': heavy ? 2.28 : 1.52,
    'Ev Sahibi 3.5 ALT': heavy ? 1.43 : 1.24,
    'Deplasman 0.5 ÜST': heavy ? 2.13 : 1.48,
    'Deplasman 0.5 ALT': heavy ? 1.46 : 2.35,
    'Deplasman 1.5 ÜST': heavy ? 5.20 : 2.85,
    'H(-1) MS 1': heavy ? 1.26 : 2.30,
    'H(-2) MS 1': heavy ? 1.62 : 3.90,
    'H(+1) MS 2': heavy ? 4.10 : 1.48,
    'H(+2) MS 2': heavy ? 2.58 : 1.18,
    'MS 1 & 1.5 ÜST': heavy ? 1.18 : 1.95,
    'MS 1 & 2.5 ÜST': heavy ? 1.24 : 2.25,
    'MS 1 & 2.5 ALT': heavy ? 3.84 : 3.30,
    'MS 1 & 3.5 ÜST': heavy ? 1.72 : 3.10,
    'MS 1 & 3.5 ALT': heavy ? 2.03 : 2.25,
    'MS 1 & 4.5 ALT': heavy ? 1.44 : 1.75,
    'MS 1 & KG Var': heavy ? 2.61 : 3.20,
    'MS 1 & KG Yok': heavy ? 1.50 : 2.45,
    'MS 2 & 1.5 ÜST': 2.85,
    'MS 2 & 2.5 ÜST': 3.40,
    'MS 2 & 2.5 ALT': 4.10,
    'MS 2 & 3.5 ALT': 3.10,
    'MS 2 & KG Var': 4.40,
    'MS 2 & KG Yok': 3.60,
    'MS X & KG Var': 4.20,
    'MS X & KG Yok': 8.50,
    '3+ Gol & 9+ Korner': 1.67,
    'Ev Sahibi 3+ Gol & 7+ Korner': heavy ? 2.08 : 3.10,
    '4+ Gol & 9+ Korner': 2.39,
    'Korner 7.5 ÜST': 1.32,
    'Korner 8.5 ÜST': 1.52,
    'Korner 9.5 ÜST': 1.74,
    'Korner 9.5 ALT': 1.96,
    'Korner 10.5 ÜST': 2.25,
    'Kart 3.5 ÜST': 1.44,
    'Kart 4.5 ÜST': 1.82,
    'Kart 4.5 ALT': 1.88,
    'Kart 5.5 ÜST': 2.45,
    'Ofsayt 2.5 ÜST': 1.46,
    'Ofsayt 3.5 ÜST': 1.86,
    'Ofsayt 3.5 ALT': 1.84
  };
  return table[p] ?? 1.65;
}

function scoreMatchesPick(pick, h, a) {
  const p = normalizePick(pick);
  const tot = h + a;
  if (p === 'MS 1' || p.startsWith('MS 1 &')) {
    if (!(h > a)) return false;
    if (p.includes('1.5 ÜST')) return tot >= 2;
    if (p.includes('2.5 ÜST')) return tot >= 3;
    if (p.includes('3.5 ÜST')) return tot >= 4;
    if (p.includes('2.5 ALT')) return tot <= 2;
    if (p.includes('3.5 ALT')) return tot <= 3;
    if (p.includes('4.5 ALT')) return tot <= 4;
    if (p.includes('KG Var')) return h > 0 && a > 0;
    if (p.includes('KG Yok')) return h === 0 || a === 0;
    return true;
  }
  if (p === 'MS 2' || p.startsWith('MS 2 &')) {
    if (!(a > h)) return false;
    if (p.includes('KG Var')) return h > 0 && a > 0;
    if (p.includes('KG Yok')) return h === 0 || a === 0;
    return true;
  }
  if (p === 'MS X' || p.startsWith('MS X &')) {
    if (h !== a) return false;
    if (p.includes('KG Var')) return h > 0;
    if (p.includes('KG Yok')) return h === 0;
    return true;
  }
  if (p === 'H(-1) MS 1') return (h - 1) > a;
  if (p === 'H(-2) MS 1') return (h - 2) > a;
  if (p === 'H(+1) MS 2') return a > (h - 1);
  if (p === 'H(+2) MS 2') return a > (h - 2);
  if (p === 'Ev Sahibi 2.5 ÜST') return h >= 3;
  if (p === 'Ev Sahibi 2.5 ALT') return h <= 2;
  if (p === 'Ev Sahibi 3.5 ALT') return h <= 3;
  if (p === 'Deplasman 0.5 ÜST') return a >= 1;
  if (p === 'Deplasman 0.5 ALT') return a === 0;
  if (p === 'Deplasman 1.5 ÜST') return a >= 2;
  if (p === '2.5 ÜST') return tot >= 3;
  if (p === '2.5 ALT') return tot <= 2;
  if (p === '3.5 ÜST') return tot >= 4;
  if (p === '3.5 ALT') return tot <= 3;
  if (p === '4.5 ÜST') return tot >= 5;
  if (p === '4.5 ALT') return tot <= 4;
  if (p === '5.5 ÜST') return tot >= 6;
  if (p === 'KG Var') return h > 0 && a > 0;
  if (p === 'KG Yok') return h === 0 || a === 0;
  return true;
}

function alignScoreToPick(pick, h, a, scoreGrid, lH, lA, pace = 1.0, heavyHome = false, hS = null, aS = null) {
  const p = normalizePick(pick);
  const gap = (hS && aS) ? ((hS.gf - aS.gf) + (aS.ga - hS.ga)) : (lH - lA);
  const dominantHome = heavyHome || gap >= 1.25;

  const sh = clamp(Number.isFinite(+h) ? Math.round(+h) : 1, 0, 6);
  const sa = clamp(Number.isFinite(+a) ? Math.round(+a) : 1, 0, 6);
  if (scoreMatchesPick(p, sh, sa)) return { h: sh, a: sa };

  if (p === 'MS 1 & KG Yok' || p === 'İY/MS 1/1') return dominantHome ? { h: 3, a: 0 } : { h: 2, a: 0 };
  if (p === 'MS 1 & KG Var') return dominantHome ? { h: 4, a: 1 } : { h: 3, a: 1 };
  if (p === 'MS 1 & 3.5 ALT' || p === 'H(-2) MS 1') return { h: 3, a: 0 };
  if (p === 'MS 1 & 4.5 ALT') return dominantHome ? { h: 4, a: 0 } : { h: 3, a: 1 };
  if (p === 'MS 1 & 3.5 ÜST' || p === '4+ Gol & 9+ Korner') return dominantHome ? { h: 4, a: 1 } : { h: 3, a: 1 };
  if (p === '3+ Gol & 9+ Korner' || p === 'Ev Sahibi 3+ Gol & 7+ Korner') return dominantHome ? { h: 4, a: 0 } : { h: 3, a: 1 };
  if (p === 'Ev Sahibi 2.5 ÜST') return { h: 3, a: 0 };
  if (p === 'Ev Sahibi 3.5 ALT') return dominantHome ? { h: 3, a: 0 } : { h: 2, a: 1 };
  if (p === 'Deplasman 0.5 ÜST') return dominantHome ? { h: 4, a: 1 } : { h: 2, a: 1 };
  if (p === 'Deplasman 0.5 ALT') return dominantHome ? { h: 3, a: 0 } : { h: 2, a: 0 };
  if (p === '2.5 ALT') return { h: 1, a: 0 };
  if (p === '3.5 ALT') return { h: 2, a: 0 };
  if (p === 'KG Yok') return lH >= lA ? { h: 3, a: 0 } : { h: 0, a: 3 };
  if (p === 'KG Var') return dominantHome ? { h: 4, a: 1 } : { h: 2, a: 1 };

  const fromGrid = scoreGrid.find((s) => scoreMatchesPick(p, s.h, s.a));
  return fromGrid ? { h: fromGrid.h, a: fromGrid.a } : { h: 3, a: 0 };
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
    if (!ctx.allowedForMatch.includes(pick) || estimatePickOdd(pick, ctx.s, ctx.consensus) < MIN_ODD) {
      pick = ctx.ranked[0]?.pick || 'MS 1 & KG Yok';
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
    const pick = underOver.includes('+2.5') ? '2.5 ÜST' : underOver.includes('-2.5') ? '2.5 ALT' : winner === 'Draw' ? 'MS X' : winner ? (Number(pct.home?.replace('%', '') || 0) >= Number(pct.away?.replace('%', '') || 0) ? 'MS 1' : 'MS 2') : null;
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
    const out = { corners: +(cSum / n).toFixed(1), cards: +(ySum / n).toFixed(1), offsides: +(oSum / n).toFixed(1), hasRealStats: true };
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
      map.set(`${ev.home_team}__${ev.away_team}`, { source: 'odds-api', heavyHome, odds: { homeOdd, drawOdd, awayOdd, over25, under25 } });
    }
  } catch { /* sessiz geç */ }
  return map;
}

async function getRates(teamId, leagueId, season, isHome, cache) {
  const key = `${teamId}:${leagueId}:${season}:${isHome ? 'H' : 'A'}`;
  if (cache.has(key)) return cache.get(key);
  const hash = Math.abs((teamId * 31 + leagueId * 17) % 97) / 97;
  const fallback = { gf: isHome ? 1.05 + hash * 1.15 : 0.75 + hash * 1.05, ga: isHome ? 0.70 + (1 - hash) * 0.95 : 0.95 + (1 - hash) * 1.15, form: 0.32 + hash * 0.52, formStr: '' };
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
    ? ALL_MARKETS
    : ALL_MARKETS.filter((p) => !p.includes('Korner') && !p.includes('Kart') && !p.includes('Ofsayt') && !p.includes('3+ Gol &') && !p.includes('4+ Gol &'));
  const filtered = base.filter((p) => {
    if (isHeavy && (p === 'MS 1' || p === '2.5 ÜST' || p === 'MS 1 & 2.5 ÜST' || p === 'MS 1 & 1.5 ÜST' || p === 'Ev Sahibi 3.5 ALT')) return false;
    return estimatePickOdd(p, s, consensus) >= MIN_ODD;
  });
  return filtered.length ? filtered : ['MS 1 & KG Yok', 'Ev Sahibi 3+ Gol & 7+ Korner', 'KG Var'];
}

function rankDataDrivenCandidates(s, consensus) {
  const isHeavy = Boolean(consensus?.heavyHome);
  const eligible = new Set(getEligiblePicks(s, consensus));
  const scores = new Map([
    ['MS 1', s.p1],
    ['MS 2', s.p2],
    ['MS X', s.pX],
    ['X-2 Çifte Şans', s.pX + s.p2],
    ['İY/MS 1/1', isHeavy ? 82 : s.p1 - 12],
    ['İY/MS X/1', isHeavy ? 72 : s.p1 - 18],
    ['2.5 ÜST', s.pO25],
    ['2.5 ALT', s.pU25],
    ['3.5 ÜST', s.pO25 - 10],
    ['3.5 ALT', s.pU25 + 14],
    ['4.5 ÜST', s.pO25 - 24],
    ['KG Var', s.pBtts + (isHeavy ? 12 : 0)],
    ['KG Yok', s.pNoBtts + (isHeavy ? 18 : 0)],
    ['Ev Sahibi 2.5 ÜST', isHeavy ? 84 : s.p1 - 6],
    ['Ev Sahibi 2.5 ALT', isHeavy ? 52 : s.pU25],
    ['Deplasman 0.5 ÜST', isHeavy ? 74 : s.pBtts],
    ['Deplasman 0.5 ALT', isHeavy ? 80 : s.pNoBtts],
    ['H(-2) MS 1', isHeavy ? 86 : s.p1 - 18],
    ['MS 1 & KG Var', isHeavy ? 76 : Math.min(s.p1, s.pBtts) + 10],
    ['MS 1 & KG Yok', isHeavy ? 90 : Math.min(s.p1, s.pNoBtts) + 10],
    ['MS 2 & KG Var', Math.min(s.p2, s.pBtts) + 8],
    ['MS 2 & KG Yok', Math.min(s.p2, s.pNoBtts) + 8],
    ['MS 1 & 2.5 ALT', isHeavy ? 58 : Math.min(s.p1, s.pU25) + 6],
    ['MS 1 & 3.5 ALT', isHeavy ? 85 : Math.min(s.p1, s.pU25) + 12],
    ['MS 1 & 4.5 ALT', isHeavy ? 82 : s.p1 + 4],
    ['MS 1 & 3.5 ÜST', isHeavy ? 79 : Math.min(s.p1, s.pO25)],
    ['3+ Gol & 9+ Korner', isHeavy ? 88 : clamp(45 + (s.estCorners - 9.5) * 8, 35, 86)],
    ['Ev Sahibi 3+ Gol & 7+ Korner', isHeavy ? 87 : 52],
    ['4+ Gol & 9+ Korner', isHeavy ? 77 : 46],
    ['Korner 8.5 ÜST', clamp(52 + (s.estCorners - 8.5) * 8, 35, 86)],
    ['Korner 9.5 ÜST', clamp(50 + (s.estCorners - 9.5) * 8 + (isHeavy ? 14 : 0), 35, 90)],
    ['Korner 9.5 ALT', clamp(50 + (9.5 - s.estCorners) * 8, 35, 82)],
    ['Korner 10.5 ÜST', clamp(46 + (s.estCorners - 10.5) * 8, 35, 84)],
    ['Kart 3.5 ÜST', clamp(54 + (s.estCards - 3.5) * 9, 35, 84)],
    ['Kart 4.5 ÜST', clamp(50 + (s.estCards - 4.5) * 10, 35, 82)],
    ['Kart 4.5 ALT', clamp(50 + (4.5 - s.estCards) * 10 + (isHeavy ? 8 : 0), 35, 84)],
    ['Ofsayt 2.5 ÜST', clamp(53 + (s.estOffsides - 2.5) * 10, 35, 84)],
    ['Ofsayt 3.5 ÜST', clamp(50 + (s.estOffsides - 3.5) * 11 + (isHeavy ? 12 : 0), 35, 88)],
    ['Ofsayt 3.5 ALT', clamp(50 + (3.5 - s.estOffsides) * 11, 35, 82)]
  ]);

  const ranked = [...eligible]
    .map((pick) => ({ pick, score: scores.get(pick) ?? 50 }))
    .sort((a, b) => b.score - a.score);
  return ranked.length ? ranked : [{ pick: 'MS 1 & KG Yok', score: 75 }];
}

function buildFallbackEditorialNote(fix, pick, s, hS, aS, consensus) {
  const h = fix.teams.home.name, a = fix.teams.away.name;
  const hAvg = hS.gf.toFixed(1), aAvg = aS.gf.toFixed(1);
  const hGa = hS.ga.toFixed(1), aGa = aS.ga.toFixed(1);
  const hForm = hS.formStr ? ` (${hS.formStr})` : '';
  const aForm = aS.formStr ? ` (${aS.formStr})` : '';

  if (consensus?.heavyHome) {
    return `${h}${hForm} iç sahada oyunun kontrolünü erken alırken ${pick} senaryosu kadro farkıyla örtüşüyor. ${a}${aForm} savunmasının ${aGa} gol yeme ortalaması, ev sahibinin ${hAvg} gol üreten hücum hattı karşısında direnç süresini kısıtlıyor.`;
  }
  if (pick.includes('Korner') || pick.includes('Gol &')) {
    return `${h}${hForm} ve ${a}${aForm} eşleşmesinde kanat trafiği ve duran top tekrarları ${pick} tercihini öne çıkarıyor. İki takımın kenar baskısı ve hücum geçişleri temponun diri kalacağını gösteriyor.`;
  }
  if (pick.includes('Kart')) {
    return `Orta saha sertliği ve geçişlerdeki faul yoğunluğu hakem yönetimini belirleyici kılıyor. ${h} ile ${a} arasındaki ikili mücadele temposu ${pick} çizgisine uyuyor.`;
  }
  if (pick.includes('Ofsayt')) {
    return `${h} ön alan baskısı ile ${a} savunma hattının zamanlaması arasında arkaya koşular öne çıkıyor. Savunma çizgisinin yerleşimi ${pick} seçimini destekliyor.`;
  }
  return `${h}${hForm} iç sahada ${hAvg} gol üretirken ${a}${aForm} deplasmanda ${aGa} gol yeme ortalamasıyla sahaya çıkıyor. Hücum verimliliği ve maç temposu ${pick} tercihinde birleşiyor.`;
}

async function analyzeWithConsensusAndGemini(fix, s, hS, aS, consensus, pickCounts, allowedForMatch) {
  const key = String(GEMINI_API_KEY || '').trim();
  if (!key) return null;
  const ranked = rankDataDrivenCandidates(s, consensus);

  const prompt = [
    'Sen deneyimli bir futbol köşe yazarısın. ASLA rakamla oran yazma, "oran", "xG", "Poisson", "model", "algoritma", "olasılık" veya "konsensüs" kelimelerini kullanma.',
    'Takım formunu, iç saha/deplasman gol-yeme ortalamalarını ve maç temposunu anlatan 2-3 cümlelik (180-340 karakter) doğal Türkçe analiz yaz.',
    `Maç: ${fix.teams.home.name} vs ${fix.teams.away.name} (${fix.league.country}: ${fix.league.name})`,
    `Ev Sahibi: form ${hS.formStr || Math.round(hS.form * 100) + '%'}, gol ${hS.gf.toFixed(1)}, yediği ${hS.ga.toFixed(1)}`,
    `Deplasman: form ${aS.formStr || Math.round(aS.form * 100) + '%'}, gol ${aS.gf.toFixed(1)}, yediği ${aS.ga.toFixed(1)}`,
    `Piyasa notu: ${consensus?.heavyHome ? `${fix.teams.home.name} ezici favori (düz MS 1 ve düşük değerli toplam gol yerine kombo, handikap veya yan piyasa seç)` : 'dengeli'}`,
    `Öne çıkan aday: ${ranked[0].pick}`,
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
  const consensus = { api_predictions: apiPred, odds_market: oddsConsensus, odds: oddsConsensus?.odds || {}, heavyHome };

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
    const activePick = ex?.is_manual && ex?.manual_normal ? ex.manual_normal : (pick?.auto_normal || ex?.auto_normal || 'MS 1 & KG Yok');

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
