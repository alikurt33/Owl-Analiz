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

const todayTR = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));
const poisson = (k, lam) => {
  let r = Math.exp(-lam);
  for (let i = 1; i <= k; i++) r *= lam / i;
  return r;
};

let cachedModels = null;

function isWon(pick, h, a) {
  if (h == null || a == null) return false;
  const p = String(pick || '').toUpperCase();
  const tot = h + a;
  if (p.includes('KG VAR') || p.includes('BTTS')) return h > 0 && a > 0;
  if (p.includes('2.5 ÜST') || p.includes('2.5 UST')) return tot >= 3;
  if (p.includes('1.5 ÜST') || p.includes('1.5 UST')) return tot >= 2;
  if (p.includes('MS 1')) return h > a;
  if (p.includes('MS X')) return h === a;
  if (p.includes('MS 2')) return a > h;
  return false;
}

function normalizePick(raw) {
  const u = String(raw || '').toUpperCase();
  if (u.includes('2.5')) return '2.5 ÜST';
  if (u.includes('1.5')) return '1.5 ÜST';
  if (u.includes('KG') || u.includes('BTTS')) return 'KG Var';
  if (u.includes('MS 1') || u === '1') return 'MS 1';
  if (u.includes('MS 2') || u === '2') return 'MS 2';
  if (u.includes('MS X') || u === 'X') return 'MS X';
  return 'KG Var';
}

function scoreMatchesPick(pick, h, a) {
  const p = normalizePick(pick);
  const tot = h + a;
  if (p === 'MS 1') return h > a;
  if (p === 'MS 2') return a > h;
  if (p === 'MS X') return h === a;
  if (p === '2.5 ÜST') return tot >= 3;
  if (p === '1.5 ÜST') return tot >= 2;
  if (p === 'KG Var') return h >= 1 && a >= 1;
  return true;
}

function alignScoreToPick(pick, h, a, scoreGrid, lH, lA) {
  const sh = clamp(Number.isFinite(+h) ? Math.round(+h) : 1, 0, 5);
  const sa = clamp(Number.isFinite(+a) ? Math.round(+a) : 1, 0, 5);
  if (scoreMatchesPick(pick, sh, sa)) return { h: sh, a: sa };

  const fromGrid = scoreGrid.find((s) => scoreMatchesPick(pick, s.h, s.a));
  if (fromGrid) return { h: fromGrid.h, a: fromGrid.a };

  const p = normalizePick(pick);
  if (p === 'MS 1') return { h: 2, a: 0 };
  if (p === 'MS 2') return { h: 0, a: 2 };
  if (p === 'MS X') return { h: 1, a: 1 };
  if (p === '2.5 ÜST') return lH >= lA ? { h: 2, a: 1 } : { h: 1, a: 2 };
  if (p === '1.5 ÜST') return lH >= lA ? { h: 2, a: 0 } : { h: 0, a: 2 };
  return { h: 1, a: 1 };
}

async function fetchStatsHub(fix) {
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
    return {
      auto_normal: normalizePick(d.normal),
      auto_score_home: clamp(+d.score_home || 1, 0, 5),
      auto_score_away: clamp(+d.score_away || 1, 0, 5),
      auto_confidence: clamp(+d.confidence || 65, 55, 88),
      auto_note: String(d.note || `StatsHub: ${fix.teams.home.name} - ${fix.teams.away.name}`).slice(0, 200)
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
      : winner === 'Draw'
        ? 'MS X'
        : winner
          ? (Number(pct.home?.replace('%', '') || 0) >= Number(pct.away?.replace('%', '') || 0) ? 'MS 1' : 'MS 2')
          : null;
    const scoreRaw = String(p.goals?.home || '').replace('-', '') || null;
    return {
      source: 'api-predictions',
      pick,
      pctHome: pct.home || '-',
      pctDraw: pct.draw || '-',
      pctAway: pct.away || '-',
      underOver: underOver || '-',
      advice: String(p.advice || '').slice(0, 110),
      scoreHint: scoreRaw
    };
  } catch { return null; }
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
    203: 'soccer_turkey_super_league',
    39: 'soccer_epl',
    88: 'soccer_netherlands_eredivisie',
    144: 'soccer_belgium_first_div',
    61: 'soccer_france_ligue_one',
    94: 'soccer_portugal_primeira_liga',
    135: 'soccer_italy_serie_a',
    78: 'soccer_germany_bundesliga',
    140: 'soccer_spain_la_liga',
    71: 'soccer_brazil_campeonato',
    40: 'soccer_efl_champ',
    307: 'soccer_saudi_arabia_pro_league'
  };
  const sport = sportByLeague[Number(leagueId)];
  if (!sport) return map;

  try {
    const url = `https://api.the-odds-api.com/v4/sports/${sport}/odds?apiKey=${ODDS_API_KEY}&regions=eu&markets=h2h,totals`;
    const res = await fetch(url);
    if (!res.ok) return map;
    const events = await res.json();
    for (const ev of events || []) {
      const h2h = ev.bookmakers?.[0]?.markets?.find((m) => m.key === 'h2h')?.outcomes || [];
      const totals = ev.bookmakers?.[0]?.markets?.find((m) => m.key === 'totals')?.outcomes || [];
      const homeOdd = h2h.find((o) => o.name === ev.home_team)?.price;
      const drawOdd = h2h.find((o) => o.name === 'Draw')?.price;
      const awayOdd = h2h.find((o) => o.name === ev.away_team)?.price;
      const over25 = totals.find((o) => o.name === 'Over' && Number(o.point) === 2.5)?.price;

      let marketPick = null;
      if (over25 && over25 <= 1.78) marketPick = '2.5 ÜST';
      else if (homeOdd && awayOdd) {
        if (homeOdd < awayOdd && homeOdd <= 1.85) marketPick = 'MS 1';
        else if (awayOdd < homeOdd && awayOdd <= 1.95) marketPick = 'MS 2';
        else if (drawOdd && drawOdd <= 3.25) marketPick = 'MS X';
      }
      map.set(`${ev.home_team}__${ev.away_team}`, {
        source: 'odds-api',
        pick: marketPick,
        odds: { homeOdd, drawOdd, awayOdd, over25 }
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
    form: 0.32 + hash * 0.52
  };
  try {
    const res = await fetch(`https://v3.football.api-sports.io/teams/statistics?team=${teamId}&league=${leagueId}&season=${season}`, {
      headers: { 'x-apisports-key': API_FOOTBALL_KEY }
    });
    const r = res.ok ? (await res.json())?.response : null;
    const side = isHome ? 'home' : 'away';
    const played = Number(r?.fixtures?.played?.[side] || 0);
    if (!played) return cache.set(key, fallback), fallback;
    const gf = clamp(Number(r.goals?.for?.total?.[side] || 0) / played, 0.3, 3.4);
    const ga = clamp(Number(r.goals?.against?.total?.[side] || 0) / played, 0.3, 3.2);
    const formStr = String(r.form || '').slice(-5);
    const pts = [...formStr].reduce((s, c) => s + (c === 'W' ? 3 : c === 'D' ? 1 : 0), 0);
    const rate = { gf, ga, form: formStr.length ? pts / (formStr.length * 3) : fallback.form };
    return cache.set(key, rate), rate;
  } catch { return cache.set(key, fallback), fallback; }
}

function computePoissonSummary(hS, aS) {
  const lH = clamp((hS.gf * 0.58 + aS.ga * 0.42) * (1.05 + (hS.form - 0.5) * 0.18), 0.4, 3.3);
  const lA = clamp((aS.gf * 0.58 + hS.ga * 0.42) * (0.95 + (aS.form - 0.5) * 0.18), 0.3, 3.0);
  let p1 = 0, pX = 0, p2 = 0, pO25 = 0, pBtts = 0;
  const scoreGrid = [];
  for (let h = 0; h <= 5; h++) {
    const ph = poisson(h, lH);
    for (let a = 0; a <= 5; a++) {
      const p = ph * poisson(a, lA);
      if (h > a) p1 += p; else if (h === a) pX += p; else p2 += p;
      if (h + a >= 3) pO25 += p;
      if (h >= 1 && a >= 1) pBtts += p;
      scoreGrid.push({ h, a, p });
    }
  }
  scoreGrid.sort((x, y) => y.p - x.p);
  return {
    lH, lA, scoreGrid,
    p1: Math.round(p1 * 100),
    pX: Math.round(pX * 100),
    p2: Math.round(p2 * 100),
    pO25: Math.round(pO25 * 100),
    pBtts: Math.round(pBtts * 100)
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
    let res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      headers: { 'x-goog-api-key': key }
    });
    if (!res.ok) {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(key)}`);
    }
    if (!res.ok) {
      cachedModels = preferred;
      return cachedModels;
    }
    const data = await res.json();
    const discovered = (data?.models || [])
      .filter((m) => Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(isTextCapableFlash);

    const ordered = [
      ...preferred.filter((m) => discovered.includes(m) || m === 'gemini-flash-lite-latest' || m === 'gemini-2.5-flash-lite'),
      ...discovered.filter((m) => !preferred.includes(m))
    ];
    cachedModels = [...new Set(ordered)].slice(0, 4);
    console.log(`[GEMINI_MODELS] ${cachedModels.join(', ')}`);
    return cachedModels;
  } catch {
    cachedModels = preferred;
    return cachedModels;
  }
}

async function callGeminiModel(model, body, key) {
  const baseUrl = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    let res = await fetch(baseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
    if (!res.ok && (res.status === 400 || res.status === 401 || res.status === 403)) {
      res = await fetch(`${baseUrl}?key=${encodeURIComponent(key)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
    }
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function analyzeWithConsensusAndGemini(fix, s, hS, aS, consensus) {
  const key = String(GEMINI_API_KEY || '').trim();
  if (!key) {
    console.warn('[GEMINI_ERR] GEMINI_API_KEY tanimli degil');
    return null;
  }

  const prompt = [
    'Sen Owl Analiz analistisin. Model xG/form verisini piyasa/konsensüs eğilimiyle karşılaştır; tek net tahmin, skor, güven ve kısa Türkçe yorum üret.',
    `Maç: ${fix.teams.home.name} vs ${fix.teams.away.name} (${fix.league.country}: ${fix.league.name})`,
    `Model xG: ${s.lH.toFixed(2)} - ${s.lA.toFixed(2)} | Form: ${Math.round(hS.form * 100)}% - ${Math.round(aS.form * 100)}%`,
    `Poisson: MS 1 %${s.p1}, MS X %${s.pX}, MS 2 %${s.p2}, 2.5 ÜST %${s.pO25}, KG Var %${s.pBtts}`,
    `Konsensüs: ${JSON.stringify(consensus)}`,
    'Kurallar: Sadece JSON döndür. "normal" şu değerlerden biri olsun: "MS 1", "MS 2", "MS X", "2.5 ÜST", "1.5 ÜST", "KG Var". Skor tahminiyle çelişmesin. "note" max 145 karakter; konsensüs ile modelin uyumunu veya ayrışmasını net yaz.',
    '{"normal":"...","score_home":0,"score_away":0,"confidence":68,"note":"..."}'
  ].join('\n');

  const body = {
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json', temperature: 0.55 }
  };

  const models = await discoverGeminiModels(key);
  for (const model of models) {
    try {
      const res = await callGeminiModel(model, body, key);
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        console.warn(`[GEMINI_ERR] ${model} HTTP ${res.status}: ${errText.slice(0, 120)}`);
        continue;
      }
      const data = await res.json();
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!parsed?.normal) continue;

      const pick = normalizePick(parsed.normal);
      const aligned = alignScoreToPick(pick, parsed.score_home, parsed.score_away, s.scoreGrid, s.lH, s.lA);
      const cPick = consensus?.pick ? normalizePick(consensus.pick) : null;
      const syncTag = cPick ? (cPick === pick ? 'Konsensüs uyumlu' : `Konsensüs ${cPick} diyor, fark var`) : 'Piyasa verisi sınırlı';

      return {
        auto_normal: pick,
        auto_score_home: aligned.h,
        auto_score_away: aligned.a,
        auto_confidence: clamp(Number(parsed.confidence ?? 66), 55, 88),
        auto_note: String(parsed.note || `${syncTag} | xG ${s.lH.toFixed(2)}-${s.lA.toFixed(2)}`).trim().slice(0, 180)
      };
    } catch (err) {
      console.warn(`[GEMINI_ERR] ${model}: ${err?.message || err}`);
    }
  }
  return null;
}

async function buildPick(fix, cache, oddsCache) {
  const hub = await fetchStatsHub(fix);
  if (hub) return hub;

  const season = fix.league.season || new Date().getUTCFullYear();
  const [hS, aS, apiPred] = await Promise.all([
    getRates(fix.teams.home.id, fix.league.id, season, true, cache),
    getRates(fix.teams.away.id, fix.league.id, season, false, cache),
    fetchApiConsensus(fix.fixture.id)
  ]);

  if (!oddsCache.has(fix.league.id)) {
    oddsCache.set(fix.league.id, await fetchOddsConsensusMap(fix.league.id));
  }
  const oddsConsensus = findOddsForMatch(fix, oddsCache.get(fix.league.id));
  const consensus = {
    api_predictions: apiPred,
    odds_market: oddsConsensus,
    pick: oddsConsensus?.pick || apiPred?.pick || null
  };

  const s = computePoissonSummary(hS, aS);
  const ai = await analyzeWithConsensusAndGemini(fix, s, hS, aS, consensus);

  if (ai) {
    console.log(`[AI+CONS] ${fix.teams.home.name} - ${fix.teams.away.name} => ${ai.auto_normal} (${ai.auto_score_home}-${ai.auto_score_away})`);
    return ai;
  }

  const pick = normalizePick(consensus.pick || (s.pO25 >= 60 ? '2.5 ÜST' : s.p1 >= s.p2 && s.p1 >= 44 ? 'MS 1' : s.p2 >= 44 ? 'MS 2' : 'KG Var'));
  const aligned = alignScoreToPick(pick, s.scoreGrid[0]?.h, s.scoreGrid[0]?.a, s.scoreGrid, s.lH, s.lA);
  const cNote = consensus.pick ? `Konsensüs: ${consensus.pick}` : `xG ${s.lH.toFixed(2)}-${s.lA.toFixed(2)}`;
  console.log(`[FALLBACK] ${fix.teams.home.name} - ${fix.teams.away.name} => ${pick} (${aligned.h}-${aligned.a})`);
  return {
    auto_normal: pick,
    auto_score_home: aligned.h,
    auto_score_away: aligned.a,
    auto_confidence: clamp(Math.max(s.p1, s.p2, s.pO25, s.pBtts, 58), 55, 84),
    auto_note: `${cNote} | Form ${Math.round(hS.form * 100)}%-${Math.round(aS.form * 100)}%`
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

  for (const fix of fixtures) {
    const extId = String(fix.fixture.id);
    const shortStatus = fix.fixture.status?.short || 'NS';
    const done = DONE_STATUSES.has(shortStatus);
    const hG = fix.goals.home, aG = fix.goals.away;
    const score = hG != null && aG != null ? `${hG} - ${aG}` : null;
    const league = fix.league.country ? `${fix.league.country}: ${fix.league.name}` : fix.league.name;

    const { data: ex } = await sb.from('matches').select('id,is_manual,status,manual_normal,auto_normal,won_expires_at').eq('external_id', extId).maybeSingle();
    const pick = ex?.is_manual ? null : await buildPick(fix, cache, oddsCache);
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
