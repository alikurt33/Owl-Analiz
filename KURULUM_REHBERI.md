# Owl Analiz (@OwlAnaliz) — Sıfır Kurulum Canlı Yayın Rehberi

Bilgisayarına hiçbir program indirmen gerekmez. Tüm adımlar doğrudan tarayıcı üzerinden ücretsiz hesaplarla tamamlanır.

## 1. Supabase Veritabanını Kur (3 dakika)
1. [supabase.com](https://supabase.com) adresinde ücretsiz hesap aç ve **New Project** diyerek bir proje oluştur.
2. Sol menüden **SQL Editor** → **New Query** aç.
3. Bu paketteki `supabase/schema.sql` dosyasının içeriğini yapıştırıp **Run** butonuna bas.
4. Sol menüden **Authentication** → **Users** → **Add User** diyerek kendi **Editör (yönetici)** e-posta ve şifreni oluştur.
5. Sol menüden **Project Settings** → **API** kısmından şu 3 bilgiyi not et:
   - `Project URL` (`SUPABASE_URL`)
   - `anon public` anahtarı (`SUPABASE_ANON_KEY`)
   - `service_role` anahtarı (`SUPABASE_SERVICE_ROLE_KEY` — sadece GitHub Secrets için, kimseyle paylaşma!)

## 2. `index.html` Dosyasını Kendi Projende Çalıştır
1. `index.html` dosyasını açıp en üstteki `OWL_CONFIG` bölümünü kendi bilgilerinle güncelle:
   ```js
   const OWL_CONFIG = {
     SUPABASE_URL: 'BURAYA_PROJECT_URL',
     SUPABASE_ANON_KEY: 'BURAYA_ANON_KEY'
   };
   ```
   *(Bu alanları doldurmazsan site otomatik olarak örnek verilerle demo modunda açılır.)*

## 3. GitHub’a Yükle & Otomatik Maç Çekimini Aç (3 dakika)
1. [github.com](https://github.com) üzerinde ücretsiz yeni bir depo (repository) oluştur (örnek: `owl-analiz`).
2. Bu klasördeki tüm dosyaları (`index.html`, `assets/`, `scripts/`, `supabase/`, `.github/`) GitHub deposuna yükle.
3. [api-football.com](https://www.api-football.com) adresinden ücretsiz hesap açıp API anahtarını kopyala (günde 100 ücretsiz istek verir).
4. GitHub deponda **Settings** → **Secrets and variables** → **Actions** → **New repository secret** yolundan şu 3 gizli değişkeni ekle:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `API_FOOTBALL_KEY`
5. **Actions** sekmesine gidip **Owl Analiz — Günlük Maç Güncelleme** → **Run workflow** ile ilk testi hemen başlat! Bundan sonra her gün **10:00 TSİ**'de otomatik çalışır.

## 4. Siteyi Ücretsiz Yayına Al (2 dakika)
- **Cloudflare Pages** veya **Vercel** hesabınla GitHub'a bağlanıp `owl-analiz` deponu seç.
- Build command boş bırak, Output directory `/` (kök dizin) olarak seçip **Deploy** de.
- Hazır! Artık `owl-analiz.pages.dev` veya özel alan adın (`owlanaliz.com`) üzerinden herkes maçları, tahminleri, oylamaları ve yorumları görebilir; sadece sen **Editör Girişi** ile tahminleri düzenleyebilir, **MBS 1** işaretleyebilir ve maç sonuçlarını girebilirsin.
