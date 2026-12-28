import { createClient } from '@supabase/supabase-js';

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_ROLE_KEY,
  API_FOOTBALL_KEY
} = process.env;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !API_FOOTBALL_KEY) {
  throw new Error('Eksik environment degiskeni var.');
}

const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY);

const LOCK_STATUSES = new Set(['1H', 'HT', '2H', 'ET', 'BT', 'P', 'FT', 'AET', 'PEN', 'LIVE']);
const DONE_STATUSES = new Set(['FT', 'AET', 'PEN']);
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

function todayTR() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Istanbul' }).format(new Date());
}

function evaluateWon(normalPick, homeGoals, awayGoals) {
  if (homeGoals === null || awayGoals === null) return false;
  const pick = String(normalPick || '').toUpperCase();
  const total = homeGoals + awayGoals;
  const btts = homeGoals > 0 && awayGoals > 0;

  if (pick.includes('KG VAR') || pick.includes('BTTS')) return btts;
  if (pick.includes('2.5 ÜST') || pick.includes('2.5 UST') || pick.includes('OVER 2.5')) return total >= 3;
  if (pick.includes('1.5 ÜST') || pick.includes('1.5 UST') || pick.includes('OVER 1.5')) return total >= 2;
  if (pick.includes('MS 1') || pick === '1') return homeGoals > awayGoals;
  if (pick.includes('MS X') || pick === 'X') return homeGoals === awayGoals;
  if (pick.includes('MS 2') || pick === '2') return awayGoals > homeGoals;
  return false;
}

function buildAutoPick(fix) {
  return {
    auto_normal: 'KG Var',
    auto_score_home: 1,
    auto_score_away: 1,
    auto_confidence: 62,
    auto_note: `${fix.teams.home.name} - ${fix.teams.away.name} icin otomatik bulten tahmini.`
  };
}

async function run() {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const date = todayTR();

  const res = await fetch(`https://v3.football.api-sports.io/fixtures?date=${date}&timezone=Europe/Istanbul`, {
    headers: { 'x-apisports-key': API_FOOTBALL_KEY }
  });
  if (!res.ok) throw new Error(`API-Football HTTP ${res.status}`);

  const json = await res.json();
  const fixtures = json.response || [];
  const deleteMatchIds = [];

  for (const fix of fixtures) {
    const extId = String(fix.fixture.id);
    const shortStatus = fix.fixture.status?.short || 'NS';
    const isFinished = DONE_STATUSES.has(shortStatus);
    const homeGoals = fix.goals.home;
    const awayGoals = fix.goals.away;
    const actualScore = homeGoals !== null && awayGoals !== null ? `${homeGoals} - ${awayGoals}` : null;

    const { data: existing } = await sb
      .from('matches')
      .select('id, is_manual, status, manual_normal, auto_normal, won_expires_at')
      .eq('external_id', extId)
      .maybeSingle();

    const activePick = existing?.is_manual && existing?.manual_normal
      ? existing.manual_normal
      : (existing?.auto_normal || 'KG Var');

    let nextStatus = existing?.status || 'pending';
    let wonExpiresAt = existing?.won_expires_at || null;

    if (isFinished) {
      const won = evaluateWon(activePick, homeGoals, awayGoals);
      nextStatus = won ? 'won' : 'lost';

      if (won && !wonExpiresAt) {
        wonExpiresAt = new Date(now + ONE_DAY_MS).toISOString();
      }

      const { error: ledgerErr } = await sb
        .from('settlement_ledger')
        .upsert({
          external_id: extId,
          league: fix.league.name,
          home_team: fix.teams.home.name,
          away_team: fix.teams.away.name,
          pick: activePick,
          source: existing?.is_manual ? 'editor' : 'model',
          actual_score: actualScore,
          status: nextStatus,
          settled_at: nowIso,
          match_time: fix.fixture.date
        }, { onConflict: 'external_id' });

      if (ledgerErr) console.error('Ledger hatasi:', extId, ledgerErr.message);
    }

    const payload = {
      external_id: extId,
      league: fix.league.name,
      league_id: fix.league.id,
      home_team: fix.teams.home.name,
      away_team: fix.teams.away.name,
      home_code: fix.teams.home.name.slice(0, 3).toUpperCase(),
      away_code: fix.teams.away.name.slice(0, 3).toUpperCase(),
      match_time: fix.fixture.date,
      match_status: shortStatus,
      prediction_locked: LOCK_STATUSES.has(shortStatus),
      actual_score: actualScore,
      status: nextStatus,
      won_expires_at: wonExpiresAt,
      ...(existing?.is_manual ? {} : buildAutoPick(fix))
    };

    const { data: upserted, error } = await sb
      .from('matches')
      .upsert(payload, { onConflict: 'external_id' })
      .select('id, status, won_expires_at')
      .single();

    if (error) {
      console.error('Upsert hatasi:', extId, error.message);
      continue;
    }

    if (isFinished && upserted.status === 'lost') {
      deleteMatchIds.push(upserted.id);
    }
  }

  const { data: expiredWon } = await sb
    .from('matches')
    .select('id')
    .eq('status', 'won')
    .not('won_expires_at', 'is', null)
    .lte('won_expires_at', nowIso);

  for (const row of expiredWon || []) {
    deleteMatchIds.push(row.id);
  }

  const uniqueDeleteIds = [...new Set(deleteMatchIds)];
  if (uniqueDeleteIds.length) {
    await sb.from('comments').delete().in('match_id', uniqueDeleteIds);
    const { error: delErr } = await sb.from('matches').delete().in('id', uniqueDeleteIds);
    if (delErr) console.error('Silme hatasi:', delErr.message);
  }

  console.log(`Tamam: ${fixtures.length} mac islenmis, ${uniqueDeleteIds.length} kayit bultenden dustu.`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
