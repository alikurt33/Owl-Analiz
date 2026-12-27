// Owl Analiz — API-Football Günlük Maç Çekme ve Otomatik Tahmin Scripti
// GitHub Actions üzerinde ücretsiz çalışır (Node.js 20+, ek paket gerektirmez).

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const API_FOOTBALL_KEY = process.env.API_FOOTBALL_KEY;

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !API_FOOTBALL_KEY) {
  console.error('Eksik ortam değişkenleri: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, API_FOOTBALL_KEY');
  process.exit(1);
}

// En bilindik ligler (API-Football League ID listesi)
const TOP_LEAGUES = new Map([
  [203, 'Süper Lig'],
  [39, 'Premier Lig'],
  [140, 'La Liga'],
  [135, 'Serie A'],
  [78, 'Bundesliga'],
  [61, 'Ligue 1'],
  [2, 'Şampiyonlar Ligi'],
  [3, 'Avrupa Ligi']
]);

// Bugünün Türkiye tarihini (YYYY-MM-DD) al
function getTodayIstanbul() {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Istanbul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  });
  return formatter.format(new Date());
}

function makeCode(name = '') {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z]/g, '')
    .slice(0, 3)
    .toUpperCase() || 'TKM';
}

// Basit, tutarlı otomatik tahmin motoru
function generateAutoPrediction(home, away, leagueId) {
  // Ekstra API isteği harcamadan (ücretsiz günlük 100 istek limiti dostu)
  // isim + lig tabanlı başlangıç modeli; gerçek oran/xG eklendiğinde kolayca geliştirilebilir.
  const powerTeams = [
    'Galatasaray', 'Fenerbahçe', 'Fenerbahce', 'Beşiktaş', 'Besiktas', 'Trabzonspor',
    'Manchester City', 'Arsenal', 'Liverpool', 'Chelsea', 'Real Madrid', 'Barcelona',
    'Atletico Madrid', 'Inter', 'AC Milan', 'Juventus', 'Napoli', 'Bayern Munich',
    'Bayer Leverkusen', 'Borussia Dortmund', 'PSG', 'Paris Saint Germain'
  ];

  const isPower = (name) => powerTeams.some((t) => name.toLowerCase().includes(t.toLowerCase()));
  const homeScorePower = (isPower(home) ? 84 : 71) + 4; // Ev sahibi avantajı
  const awayScorePower = isPower(away) ? 82 : 70;
  const diff = homeScorePower - awayScorePower;

  let normal = 'MS 1';
  let sh = 2;
  let sa = 1;
  let conf = 63;
  let note = `${home} iç saha avantajıyla bir adım önde. Kontrollü fakat gollü bir mücadele bekleniyor.`;

  if (diff >= 12) {
    normal = 'MS 1';
    sh = 2;
    sa = 0;
    conf = 74;
    note = `${home} kadro kalitesi ve saha avantajıyla belirgin favori görünüyor.`;
  } else if (diff <= -8) {
    normal = 'MS 2';
    sh = 1;
    sa = 2;
    conf = 70;
    note = `${away} deplasmanda olmasına rağmen hücum gücüyle öne çıkıyor.`;
  } else if (leagueId === 203 || leagueId === 78 || leagueId === 39) {
    normal = 'KG Var';
    sh = 2;
    sa = 1;
    conf = 64;
    note = `İki tarafın da skor üretme eğilimi yüksek. Karşılıklı gol seçeneği öne çıkıyor.`;
  } else {
    normal = '2.5 Üst';
    sh = 2;
    sa = 1;
    conf = 61;
    note = `Hücum temposu yüksek geçmeye aday bir karşılaşma. En az 3 gol bekleniyor.`;
  }

  return { normal, sh, sa, conf, note };
}

async function fetchTodayFixtures(dateStr) {
  const url = `https://v3.football.api-sports.io/fixtures?date=${encodeURIComponent(dateStr)}&timezone=Europe/Istanbul`;
  const res = await fetch(url, {
    headers: { 'x-apisports-key': API_FOOTBALL_KEY }
  });
  if (!res.ok) {
    throw new Error(`API-Football hatası: HTTP ${res.status}`);
  }
  const data = await res.json();
  if (data.errors && Object.keys(data.errors).length > 0) {
    throw new Error(`API-Football yanıt hatası: ${JSON.stringify(data.errors)}`);
  }
  return data.response || [];
}

async function upsertMatches(rows) {
  if (rows.length === 0) return;
  const url = `${SUPABASE_URL.replace(/\/$/, '')}/rest/v1/matches?on_conflict=external_id`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=ignore-duplicates,return=minimal'
    },
    body: JSON.stringify(rows)
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Supabase yazma hatası (${res.status}): ${errText}`);
  }
}

async function main() {
  const today = getTodayIstanbul();
  console.log(`[Owl Analiz] ${today} tarihli büyük lig maçları çekiliyor...`);

  const fixtures = await fetchTodayFixtures(today);
  const filtered = fixtures.filter((f) => TOP_LEAGUES.has(f.league?.id));

  console.log(`Toplam ${fixtures.length} maç bulundu, ${filtered.length} tanesi seçili büyük liglerde.`);

  const rows = filtered.map((f) => {
    const leagueId = f.league.id;
    const leagueName = TOP_LEAGUES.get(leagueId) || f.league.name;
    const home = f.teams.home.name;
    const away = f.teams.away.name;
    const pred = generateAutoPrediction(home, away, leagueId);

    return {
      external_id: String(f.fixture.id),
      league: leagueName,
      league_id: leagueId,
      home_team: home,
      away_team: away,
      home_logo: f.teams.home.logo || null,
      away_logo: f.teams.away.logo || null,
      home_code: makeCode(home),
      away_code: makeCode(away),
      match_time: f.fixture.date,
      is_mbs1: leagueId === 203, // Süper Lig maçları varsayılan olarak MBS 1 işaretli gelir; Editör Modu'nda istediğini değiştir.
      auto_normal: pred.normal,
      auto_score_home: pred.sh,
      auto_score_away: pred.sa,
      auto_confidence: pred.conf,
      auto_note: pred.note,
      status: 'pending'
    };
  });

  if (rows.length > 0) {
    await upsertMatches(rows);
    console.log(`[Owl Analiz] ${rows.length} maç Supabase veritabanına aktarıldı.`);
  } else {
    console.log('[Owl Analiz] Bugün seçili liglerde yeni maç yok.');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
