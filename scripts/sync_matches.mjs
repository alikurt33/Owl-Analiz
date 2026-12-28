import { createClient } from '@supabase/supabase-js';

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  API_FOOTBALL_KEY,
  STATSHUB_ENDPOINT,
  STATSHUB_TOKEN,
  GEMINI_API_KEY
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
      auto_normal: String(d.normal),
      auto_score_home: Number.isFinite(+d.score_home) ? +d.score_home : 1,
      auto_score_away: Number.isFinite(+d.score_away) ? +d.score_away : 1,
      auto_confidence: clamp(+d.confidence || 65, 55, 88),
      auto_note: String(d.note || `StatsHub: ${fix.teams.home.name} - ${fix.teams.away.name}`).slice(0, 200)
    };
  } catch { return null; }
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
  let p1 = 0, pX = 0, p2 = 0, pO25 = 0, pBtts = 0, best = { h: 1, a: 1, p: -1 };
  for (let h = 0; h <= 5; h++) {
    const ph = poisson(h, lH);
    for (let a = 0; a <= 5; a++) {
      const p = ph * poisson(a, lA);
      if (h > a) p1 += p; else if (h === a) pX += p; else p2 += p;
      if (h + a >= 3) pO25 += p;
      if (h >= 1 && a >= 1) pBtts += p;
      if (p > best.p) best = { h, a, p };
    }
  }
  return {
    lH, lA, best,
    p1: Math.round(p1 * 100),
    pX: Math.round(pX * 100),
    p2: Math.round(p2 * 100),
    pO25: Math.round(pO25 * 100),
    pBtts: Math.round(pBtts * 100)
  };
}

async function analyzeWithGemini(fix, s, hS, aS) {
  if (!GEMINI_API_KEY) return null;
  const prompt = [
    'Sen Owl Analiz futbol analistisin. Verilen maçı kendi içinde analiz et ve tek bir net tahmin + skor + güven + kısa Türkçe yorum üret.',
    `Maç: ${fix.teams.home.name} vs ${fix.teams.away.name} (${fix.league.country}: ${fix.league.name})`,
    `İç saha/deplasman xG: ${s.lH.toFixed(2)} - ${s.lA.toFixed(2)}`,
    `Son 5 maç form: ${Math.round(hS.form * 100)}% - ${Math.round(aS.form * 100)}%`,
    `Poisson olasılıkları: MS 1 %${s.p1}, MS X %${s.pX}, MS 2 %${s.p2}, 2.5 ÜST %${s.pO25}, KG Var %${s.pBtts}`,
    'Kurallar: Sadece geçerli JSON döndür. "normal" şu değerlerden biri olsun: "MS 1", "MS 2", "MS X", "2.5 ÜST", "1.5 ÜST", "KG Var". "note" en fazla 150 karakter, klişesiz ve maçın dinamiğine özel Türkçe yorum olsun.',
    '{"normal":"...","score_home":0,"score_away":0,"confidence":68,"note":"..."}'
  ].join('\n');

  const models = ['gemini-2.5-flash', 'gemini-2.0-flash'];
  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ parts: [{ text: prompt }] }],
            generationConfig: { responseMimeType: 'application/json', temperature: 0.7 }
          })
        }
      );
      if (!res.ok) continue;
      const data = await res.json();
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      if (!parsed?.normal) continue;
      return {
        auto_normal: String(parsed.normal).trim().slice(0, 24),
        auto_score_home: clamp(Number(parsed.score_home ?? s.best.h), 0, 5),
        auto_score_away: clamp(Number(parsed.score_away ?? s.best.a), 0, 5),
        auto_confidence: clamp(Number(parsed.confidence ?? 66), 55, 88),
        auto_note: String(parsed.note || '').trim().slice(0, 180)
      };
    } catch { /* sonraki modele geç */ }
  }
  return null;
}

async function buildPick(fix, cache) {
  const hub = await fetchStatsHub(fix);
  if (hub) return hub;

  const season = fix.league.season || new Date().getUTCFullYear();
  const [hS, aS] = await Promise.all([
    getRates(fix.teams.home.id, fix.league.id, season, true, cache),
    getRates(fix.teams.away.id, fix.league.id, season, false, cache)
  ]);

  const s = computePoissonSummary(hS, aS);
  const ai = await analyzeWithGemini(fix, s, hS, aS);

  if (ai) {
    console.log(`[AI] ${fix.teams.home.name} - ${fix.teams.away.name} => ${ai.auto_normal} (${ai.auto_score_home}-${ai.auto_score_away})`);
    return ai;
  }

  const fallbackPick = s.pO25 >= 58 ? '2.5 ÜST' : s.p1 >= s.p2 && s.p1 >= 44 ? 'MS 1' : s.p2 >= 44 ? 'MS 2' : 'KG Var';
  console.log(`[FALLBACK] ${fix.teams.home.name} - ${fix.teams.away.name} => ${fallbackPick}`);
  return {
    auto_normal: fallbackPick,
    auto_score_home: s.best.h,
    auto_score_away: s.best.a,
    auto_confidence: clamp(Math.max(s.p1, s.p2, s.pO25, s.pBtts, 58), 55, 84),
    auto_note: `xG ${s.lH.toFixed(2)}-${s.lA.toFixed(2)} | Form ${Math.round(hS.form * 100)}%-${Math.round(aS.form * 100)}%`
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
  const cache = new Map(), delIds = [];

  for (const fix of fixtures) {
    const extId = String(fix.fixture.id);
    const shortStatus = fix.fixture.status?.short || 'NS';
    const done = DONE_STATUSES.has(shortStatus);
    const hG = fix.goals.home, aG = fix.goals.away;
    const score = hG != null && aG != null ? `${hG} - ${aG}` : null;
    const league = fix.league.country ? `${fix.league.country}: ${fix.league.name}` : fix.league.name;

    const { data: ex } = await sb.from('matches').select('id,is_manual,status,manual_normal,auto_normal,won_expires_at').eq('external_id', extId).maybeSingle();
    const pick = ex?.is_manual ? null : await buildPick(fix, cache);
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
