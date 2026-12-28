import { createClient } from '@supabase/supabase-js';

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  API_FOOTBALL_KEY,
  STATSHUB_ENDPOINT,
  STATSHUB_TOKEN
} = process.env;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !API_FOOTBALL_KEY) {
  throw new Error('Eksik environment degiskeni var.');
}

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const LOCK_STATUSES = new Set(['1H', 'HT', '2H', 'ET', 'BT', 'P', 'FT', 'AET', 'PEN', 'LIVE']);
const DONE_STATUSES = new Set(['FT', 'AET', 'PEN']);
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

// 203: Super Lig, 39: EPL, 88: Eredivisie, 144: Pro League, 61: Ligue 1, 94: Primeira Liga,
// 135: Serie A, 78: Bundesliga, 140: LaLiga, 71: Serie A (Brezilya), 40: Championship, 307: Saudi Pro League
const ALLOWED_LEAGUE_IDS = new Set([203, 39, 88, 144, 61, 94, 135, 78, 140, 71, 40, 307]);

function todayTR() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function poissonPmf(k, lambda) {
  let res = Math.exp(-lambda);
  for (let i = 1; i <= k; i++) res *= lambda / i;
  return res;
}

function evaluateWon(normalPick, homeGoals, awayGoals) {
  if (homeGoals === null || awayGoals === null) return false;
  const pick = String(normalPick || '').toUpperCase();
  const total = homeGoals + awayGoals;
  const btts = homeGoals > 0 && awayGoals > 0;

  if (pick.includes('KG VAR') || pick.includes('BTTS')) return btts;
  if (pick.includes('KG YOK')) return !btts;
  if (pick.includes('2.5 ÜST') || pick.includes('2.5 UST')) return total >= 3;
  if (pick.includes('1.5 ÜST') || pick.includes('1.5 UST')) return total >= 2;
  if (pick.includes('MS 1')) return homeGoals > awayGoals;
  if (pick.includes('MS X')) return homeGoals === awayGoals;
  if (pick.includes('MS 2')) return awayGoals > homeGoals;
  return false;
}

async function fetchStatsHubOverride(fix) {
  if (!STATSHUB_ENDPOINT) return null;
  try {
    const url = new URL(STATSHUB_ENDPOINT);
    url.searchParams.set('fixture_id', String(fix.fixture.id));
    url.searchParams.set('league_id', String(fix.league.id || ''));
    url.searchParams.set('home', fix.teams.home.name);
    url.searchParams.set('away', fix.teams.away.name);

    const headers = { Accept: 'application/json' };
    if (STATSHUB_TOKEN) headers.Authorization = `Bearer ${STATSHUB_TOKEN}`;

    const res = await fetch(url.toString(), { headers });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data.normal !== 'string') return null;

    return {
      auto_normal: data.normal,
      auto_score_home: Number.isFinite(Number(data.score_home)) ? Number(data.score_home) : 1,
      auto_score_away: Number.isFinite(Number(data.score_away)) ? Number(data.score_away) : 1,
      auto_confidence: clamp(Number(data.confidence) || 65, 52, 88),
      auto_note: String(data.note || `StatsHub: ${fix.teams.home.name} - ${fix.teams.away.name}`).slice(0, 220)
    };
  } catch {
    return null;
  }
}

async function fetchTeamGoalRates(teamId, leagueId, season, isHome, cache) {
  const key = `${teamId}:${leagueId}:${season}:${isHome ? 'H' : 'A'}`;
  if (cache.has(key)) return cache.get(key);

  const hash = Math.abs((teamId * 31 + leagueId * 17) % 97) / 97;
  const fallback = {
    gf: isHome ? 1.15 + hash * 0.75 : 0.95 + hash * 0.65,
    ga: isHome ? 0.95 + (1 - hash) * 0.65 : 1.15 + (1 - hash) * 0.75,
    formRate: 0.4 + hash * 0.35
  };

  try {
    const url = `https://v3.football.api-sports.io/teams/statistics?team=${teamId}&league=${leagueId}&season=${season}`;
    const res = await fetch(url, { headers: { 'x-apisports-key': API_FOOTBALL_KEY } });
    if (!res.ok) {
      cache.set(key, fallback);
      return fallback;
    }
    const json = await res.json();
    const r = json?.response;
    if (!r || !r.fixtures?.played) {
      cache.set(key, fallback);
      return fallback;
    }

    const side = isHome ? 'home' : 'away';
    const played = Number(r.fixtures.played[side] || 0);
    const gfTotal = Number(r.goals?.['for']?.total?.[side] || 0);
    const gaTotal = Number(r.goals?.against?.total?.[side] || 0);
    const formStr = String(r.form || '').slice(-5);
    const pts = [...formStr].reduce((acc, ch) => acc + (ch === 'W' ? 3 : ch === 'D' ? 1 : 0), 0);

    const rate = {
      gf: played > 0 ? clamp(gfTotal / played, 0.35, 3.2) : fallback.gf,
      ga: played > 0 ? clamp(gaTotal / played, 0.35, 3.0) : fallback.ga,
      formRate: formStr.length > 0 ? pts / (formStr.length * 3) : fallback.formRate
    };
    cache.
