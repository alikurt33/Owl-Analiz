-- Owl Analiz (@OwlAnaliz) — Supabase Veritabanı Şeması
-- Bu kodun tamamını Supabase -> SQL Editor -> New Query ekranına yapıştırıp "Run" deyin.

create extension if not exists "pgcrypto";

-- 1. Maçlar ve Tahminler Tablosu
create table if not exists public.matches (
  id uuid primary key default gen_random_uuid(),
  external_id text unique,                 -- API-Football fixture ID (tekrar eklemeyi önler)
  league text not null,
  league_id integer,
  home_team text not null,
  away_team text not null,
  home_logo text,
  away_logo text,
  home_code text default 'EV',
  away_code text default 'DEP',
  match_time timestamptz not null,
  is_mbs1 boolean not null default false,  -- iddaa.com Tek Maç (MBS 1) işareti

  -- Otomatik sistem tahmini
  auto_normal text not null,
  auto_score_home integer not null default 1,
  auto_score_away integer not null default 1,
  auto_confidence integer not null default 60,
  auto_note text default '',

  -- Owl Analiz özel düzenleme (isteğe bağlı)
  is_manual boolean not null default false,
  manual_normal text,
  manual_score_home integer,
  manual_score_away integer,
  manual_confidence integer,
  manual_note text,

  -- Şeffaf sonuç takibi
  status text not null default 'pending' check (status in ('pending', 'won', 'lost')),
  actual_score text default '',

  -- Topluluk oylaması sayaçları
  votes_home integer not null default 0,
  votes_draw integer not null default 0,
  votes_away integer not null default 0,

  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Topluluk Yorumları Tablosu
create table if not exists public.comments (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches(id) on delete cascade,
  author text not null check (char_length(author) between 1 and 32),
  body text not null check (char_length(body) between 1 and 300),
  likes integer not null default 0,
  created_at timestamptz not null default now()
);

-- Performans indeksleri
create index if not exists idx_matches_time on public.matches (match_time desc);
create index if not exists idx_matches_mbs1 on public.matches (is_mbs1);
create index if not exists idx_comments_match on public.comments (match_id, created_at desc);

-- Güncelleme zamanı trigger'ı
create or replace function public.handle_updated_at()
returns trigger as $$
begin
  new.updated_at = now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists trg_matches_updated_at on public.matches;
create trigger trg_matches_updated_at
  before update on public.matches
  for each row execute function public.handle_updated_at();

-- Güvenli Oy Artırma Fonksiyonu (Herkese açık, sadece sayaç artırır)
create or replace function public.cast_vote(p_match_id uuid, p_pick text, p_prev_pick text default null)
returns void
language plpgsql
security definer
as $$
begin
  if p_prev_pick = 'home' then
    update public.matches set votes_home = greatest(0, votes_home - 1) where id = p_match_id;
  elsif p_prev_pick = 'draw' then
    update public.matches set votes_draw = greatest(0, votes_draw - 1) where id = p_match_id;
  elsif p_prev_pick = 'away' then
    update public.matches set votes_away = greatest(0, votes_away - 1) where id = p_match_id;
  end if;

  if p_pick = 'home' then
    update public.matches set votes_home = votes_home + 1 where id = p_match_id;
  elsif p_pick = 'draw' then
    update public.matches set votes_draw = votes_draw + 1 where id = p_match_id;
  elsif p_pick = 'away' then
    update public.matches set votes_away = votes_away + 1 where id = p_match_id;
  end if;
end;
$$;

-- Güvenli Yorum Beğenme Fonksiyonu
create or replace function public.toggle_comment_like(p_comment_id uuid, p_delta integer)
returns void
language plpgsql
security definer
as $$
begin
  if p_delta in (1, -1) then
    update public.comments set likes = greatest(0, likes + p_delta) where id = p_comment_id;
  end if;
end;
$$;

-- Row Level Security (RLS) Kuralları
alter table public.matches enable row level security;
alter table public.comments enable row level security;

-- Maçları herkes okuyabilir
drop policy if exists "matches_public_read" on public.matches;
create policy "matches_public_read" on public.matches for select using (true);

-- Maç ekleme, düzenleme ve silme SADECE giriş yapmış Editör (authenticated) hesabına açık
drop policy if exists "matches_admin_write" on public.matches;
create policy "matches_admin_write" on public.matches
  for all to authenticated
  using (true)
  with check (true);

-- Yorumları herkes okuyabilir ve yeni yorum ekleyebilir
drop policy if exists "comments_public_read" on public.comments;
create policy "comments_public_read" on public.comments for select using (true);

drop policy if exists "comments_public_insert" on public.comments;
create policy "comments_public_insert" on public.comments for insert with check (true);

-- Yorum silme SADECE Editör hesabına açık
drop policy if exists "comments_admin_delete" on public.comments;
create policy "comments_admin_delete" on public.comments
  for delete to authenticated
  using (true);

-- RPC izinleri
grant execute on function public.cast_vote(uuid, text, text) to anon, authenticated;
grant execute on function public.toggle_comment_like(uuid, integer) to anon, authenticated;
