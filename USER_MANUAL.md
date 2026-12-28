# Geçici Etkinlik Denetim Sistemi - Kullanım Kılavuzu

Bu belge, Geçici Etkinlik Denetim Sistemi'nin (GEDS) güncel kullanımı, güvenlik kuralları, özellikleri ve rol tabanlı yetkilerini detaylandırmak amacıyla hazırlanmıştır.

---

## 1. Amaç ve Kapsam

**Amaç:**
Bu dokümanın amacı; Geçici Etkinlik Denetim Sistemi'nin (GEDS) etkin kullanımı, yönetimi ve sürdürülebilirliği konusunda kullanıcıları bilgilendirmektir. Sistem; etkinliklerde görev alacak personelin kimlik doğrulaması, geçerlilik süresi kontrolü, firma/etkinlik kotalarına uyulması ve aynı kişinin çakışan saatlerdeki farklı etkinliklerde mükerrer görev almasının engellenmesi amacıyla geliştirilmiştir.

**Kapsam:**
Bu kullanım kılavuzu; güvenli giriş ve oturum yönetimi, kullanıcı ve yetki yönetimi, etkinlik ve akreditasyon yönetimi, toplu silme işlemleri, TC Kimlik Numarası ile anlık denetim, otomatik etkinlik sonlandırma, çevrimdışı durum uyarıları, Excel raporlama ve cihazlar arası canlı veri senkronizasyonu özelliklerini kapsar.

---

## 2. Giriş İşlemleri ve Oturum Güvenliği

Sisteme iki farklı yetki seviyesi ile giriş yapılabilir:
- **Kullanıcı Girişi:** Saha personeli için tasarlanmıştır.
- **Yönetici Girişi:** Tam yetkili sistem yöneticileri için tasarlanmıştır.

> **Not:** Giriş yaparken üst kısımdaki sekmelerden uygun rolü ("Kullanıcı Girişi" veya "Yönetici Girişi") seçtiğinizden emin olun.

### Güvenlik Kuralları
- **30 Dakika Hareketsizlikte Otomatik Çıkış:** Kullanıcı 30 dakika boyunca hiçbir işlem (fare, tıklama, klavye, kaydırma veya dokunma) yapmazsa — sekme arka planda veya cihaz uykuda olsa bile — oturum otomatik olarak sonlandırılır ve giriş ekranında bilgilendirme mesajı gösterilir.
- **Tek Cihaz Oturum Kontrolü:** Aynı kullanıcı hesabıyla başka bir cihazdan veya tarayıcıdan giriş yapıldığında, önceki cihazdaki açık oturum anında kapatılır ve giriş ekranında bilgilendirme gösterilir. (Aynı tarayıcıda birden fazla sekme açmak oturumu kapatmaz.)

---

## 3. Yönetici (Admin) Kılavuzu

Yönetici, sistemin tüm fonksiyonlarına erişim hakkına sahiptir.

### 3.1. Ana Panel (Dashboard)
- **Aktif Denetimler:** Henüz veri girişi başlamamış aktif etkinlikleri listeler.
- **Devam Eden Denetimler:** Kayıt yapılmaya başlanmış ancak henüz bitirilmemiş etkinlikleri, firma bazlı hedefleri ve personel okutma dağılımlarını gösterir.
- **Pasif Etkinlikler:** Tamamlanmış, eksik personelle bitirilmiş veya 3 saat sonunda otomatik kapatılmış arşiv etkinlikleridir (yıl ve ay klasörleri halinde gruplanır).

### 3.2. Etkinlik ve Akreditasyon Yönetimi
- **Etkinlik Ekle:** **"+ Ekle"** butonuyla tekli etkinlik veya **"Excel Yükle"** butonuyla toplu etkinlik ekleyebilirsiniz (çoklu firma desteği mevcuttur).
- **Toplu Silme:** Üst menüdeki kırmızı **"Toplu Sil"** butonuyla aktif, devam eden veya açık ay klasörlerindeki pasif etkinlikleri işaretleyip onaylayarak tek seferde anında silebilirsiniz.
- **Akreditasyon:** Her etkinlik kartındaki kalkan ikonuyla akreditasyon hedefi ve personel listesi tanımlayabilirsiniz.
- **Sayacı Eşitle:** Gerekli durumlarda pasif etkinlik kartındaki turuncu yenileme ikonuyla veritabanındaki kayıtları yeniden saydırabilirsiniz.
- **Etkinliği İade Etme:** Pasif etkinlikteki geri alma (**İade Et**) ikonuyla kapalı bir etkinliği tekrar aktif hale getirebilirsiniz. İade edilen etkinliklere yeni bir 3 saatlik çalışma penceresi tanınır.

### 3.3. Kullanıcı Yönetimi
Üst menüdeki **"Kullanıcı"** sekmesinden erişilir:
- **Kullanıcı Ekle / Düzenle / Şifre:** Yeni personel tanımlayabilir, rol (Yönetici/Kullanıcı) düzenleyebilir ve şifre sıfırlayabilirsiniz.
- **Toplu Kullanıcı Silme:** Kırmızı **"Toplu Sil"** butonuyla birden fazla kullanıcıyı seçip tek seferde silebilirsiniz (giriş yaptığınız kendi hesabınız güvenlik gereği seçilemez).
- **Personel Akreditasyon İstatistikleri:** Kullanıcı sekmesi altından personel bazlı akreditasyon özetlerini inceleyebilirsiniz.

### 3.4. Denetim Ekranı (Yönetici Özellikleri)
- **Excel Yükle:** Denetim ekranındaki yeşil buton ile toplu TC listesi yüklenebilir; çakışma ve mükerrer kontrolleri otomatik uygulanır.

---

## 4. Kullanıcı (Personel) Kılavuzu

### 4.1. Kısıtlamalar
- Yeni etkinlik veya kullanıcı oluşturamaz, düzenleyemez ve silemezler.
- Toplu Excel yüklemesi yapamaz ve pasif etkinlikleri tekrar açamazlar.

### 4.2. Denetim Başlatma ve TC Okutma
1. Ana ekrandan görevli olduğunuz etkinliği (çoklu firmalıysa ilgili firmayı) seçip denetime başlayın.
2. TC Kimlik Numarasını girin veya okutun.

**Sistem şu kontrolleri yapar:**
1. **Veritabanı Kontrolü:** Yeşil uyarı kişinin veritabanında kayıtlı ve geçerli olduğunu, kırmızı uyarı ise bulunamadığını veya kimlik geçerlilik süresinin dolduğunu bildirir.
2. **Çakışma Kontrolü:** Kişi aynı saat aralığındaki başka bir etkinlikte kayıtlıysa kayıt reddedilir ve hangi etkinlikte / kim tarafından kaydedildiği gösterilir.
3. **Hedef Kotası:** Belirlenen hedef sayıya ulaşıldığında yeni kayıt alımı durdurulur.
4. **Hatalı Kayıt Silme:** Satır sonundaki çöp kutusu ikonuna basıldığında yanlışlıkla silmeyi önlemek için onay penceresi açılır; onaylanan kayıt anında kotadan düşülür.

### 4.3. Denetimi Bitirme ve 3 Saat Otomatik Kapanma
- **Denetimi Bitir:** Hedef sayıya ulaşıldığında aktif olur; basıldığında liste Excel olarak indirilir ve etkinlik **Tamamlandı** olarak pasife alınır.
- **Eksik Personel İle Bitir:** Hedef sayıya ulaşılmadan denetimi kapatmak gerektiğinde onay alınarak Excel indirilir ve etkinlik **Eksik Personel İle Bitirildi** olarak pasife alınır.
- **3 Saat Sonunda Otomatik Sonlandırma:** Bir etkinlik bitiş saatinden itibaren **3 saat içinde** manuel kapatılmazsa sistem tarafından otomatik olarak **Pasif Etkinlikler** bölümüne taşınır (hedef dolduysa *Tamamlandı*, eksikse *Eksik Personel İle Bitirildi* ve *Otomatik Kapatıldı* etiketiyle).

---

## 5. Bağlantı Durumu ve İpuçları

- **Çevrimdışı Bağlantı Uyarısı:** İnternet bağlantınız koptuğunda giriş ekranında kırmızı **"Sistem Çevrimdışı (İnternet Bağlantısı Yok)"** durumu ve tüm ekranların üstünde kırmızı uyarı şeridi görünür. Bağlantı geri geldiğinde veriler otomatik senkronize edilir.
- **Gerçek Zamanlı Çalışma:** Bir cihazda yapılan TC okutma işlemi, aynı etkinlikteki diğer cihazlarda anlık olarak güncellenir.
