---
type: product-requirements
doc_kind: reference
title: CrashPilot v0.1.0 Product Requirements
description: Original product requirements (FR-1…FR-7), architecture intent and long-term roadmap for CrashPilot.
tags: [prd, requirements, roadmap, crashlytics, claude-code-plugin]
---

# Product Requirements Document (PRD): CrashPilot (`v0.1.0`)

> **"From Production Crash to Verified Fix. Autonomously."**

| Metadata | Detay |
| --- | --- |
| **Ürün Adı** | **CrashPilot** |
| **Hedef Sürüm** | `v0.1.0` (Skill-First Open-Source Release) |
| **Mimari Yaklaşım** | Skill-Driven AI Orchestration + Minimal Utility Scripts |
| **Lisans** | MIT License |
| **Birincil Hedef (`v0.1.0`)** | Claude Code Plugin & Agent Skills Ekosistemi |
| **Temel Veri Altyapısı** | Resmi Firebase Crashlytics MCP (`firebase-tools`) |
| **Tam Destek (`v0.1.0`)** | Native iOS (Swift / Obj-C) & Native Android (Kotlin / Java) |

---

## 1. Yönetici Özeti ve Mimari Felsefe

**CrashPilot**, Firebase Crashlytics üzerindeki canlı üretim hatalarını geliştiricinin yerel kod tabanı, Git geçmişi ve mevcut test altyapısıyla birleştirerek kanıta dayalı Kök Neden Analizi (RCA) ve projeye uyumlu regresyon testleri üreten açık kaynaklı bir **Mobile Reliability Engineering** eklentisidir.

### Bu Revizyondaki Üç Temel Mimari Karar

1. **Script Yerine Best-Practice Odaklı Zengin Skill Mimarisi:** Ağır ve kırılgan Node.js script yığınları yerine; Claude'un muhakeme gücünü en üst düzeyde kullanan, detaylı karar ağaçları, platform mühendislik kuralları ve few-shot örneklerle donatılmış **modüler Agent Skills (`SKILL.md` + `references/`)** mimarisi merkeze alınır. Script katmanı yalnızca dosya tarama ve PII maskeleme gibi çok temel yardımcı işlemlerle sınırlandırılır.
2. **Firebase Sembolizasyon Varsayımı (Zero Local Symbolication Overhead):** Modern Android (Crashlytics Gradle Plugin) ve iOS (Xcode Run Script / dSYM upload) projelerinde mapping ve sembol dosyaları derleme sırasında Firebase'e otomatik yüklenir. Bu nedenle CrashPilot, karmaşık yerel `retrace` / `dwarfdump` motorları taşımaz; Firebase MCP'den gelen stack trace'lerin varsayılan olarak çözümlenmiş (symbolicated) olduğunu kabul eder ve yalnızca eksik/obfuscated izlerle karşılaştığında kullanıcıyı uyararak upload ayarını düzeltmesine rehberlik eder.
3. **Projeye Uyumlu ve Yapılandırılabilir Test Üretimi:** Sabit bir test şablonu dayatmak yerine ajan, mevcut projenin test mimarisini (JUnit4/5, MockK, Mockito, Turbine, XCTest, Swift Testing vb.) otomatik analiz ederek birebir aynı stilde test yazar ve kullanıcının `.crashpilot.json` üzerinden test tercihlerini kolayca özelleştirmesine olanak tanır.

**"Zero Backend. Local-First. No Additional Database."**
CrashPilot harici bir sunucu veya veritabanı kullanmaz; tüm analiz doğrudan geliştiricinin yerel çalışma alanında gerçekleşir. *(Not: CrashPilot kendi sunucusuna veri toplamaz; analiz bağlamı kullanıcının aktif AI sağlayıcısının —örneğin Claude Code üzerinden Anthropic— veri politikaları kapsamında işlenir.)*

---

## 2. Firebase MCP İlişkisi: Tamamlayıcı Mühendislik Katmanı

CrashPilot, resmi Firebase Crashlytics MCP sunucusuna (`crashlytics:connect` ve Crashlytics araçları) rakip olmaz; doğrudan onun sağladığı telemetri ve resmi inceleme rehberleri (`crashlytics_investigations_guide`, `crashlytics_issues_guide`, `crashlytics_reports_guide`, `app_id_guide`) üzerine inşa edilen kullanıcı dostu bir yerel mühendislik katmanıdır.

| Katman | Resmi Firebase Crashlytics MCP | CrashPilot (`v0.1.0` Skill Layer) |
| --- | --- | --- |
| **Telemetri & Rehberler** | Issue listesi, stack trace, event logları ve resmi Firebase inceleme rehberlerini sunar. | Bu verileri ve rehberleri yerel kod tabanı kurallarıyla birleştirir. |
| **Sembol Durumu** | Yüklenmiş `mapping.txt` / `.dSYM` üzerinden çözümlenmiş stack trace döner. | Çözümlenmiş izi doğrudan yerel koda bağlar; eksik sembol varsa CI/build upload ayarını gösterir. |
| **Git & Kod Bağlamı** | Yalnızca hata satırını gösterir. | `git blame`, commit geçmişi ve PR bağlamıyla hatayı tetikleyen değişikliği kanıtlar. |
| **Test & Doğrulama** | Genel kod önerisi sunar. | Projenin mevcut test kütüphanesi ve stiline uygun regresyon testi yazıp çalıştırır. |
| **Güvenlik** | Ham event logları ve custom key'leri döner. | Analiz ve raporlama öncesinde PII/Token redaksiyonu uygular. |

---

## 3. Sistem Mimarisi: Skill-First Claude Code Plugin Yapısı

Plugin adı `crashpilot` olarak tanımlanır ve `commands/` altındaki ince giriş noktaları `/crashpilot:<komut>` ad alanıyla çalışır. Asıl uzmanlık ve yönlendirme mantığı `skills/crashpilot/SKILL.md` ve `references/` altındaki best-practice dokümanlarında yer alır.

```text
crashpilot/
├── .claude-plugin/
│   └── plugin.json                 # Plugin manifesti ("name": "crashpilot", "version": "0.1.0")
├── .mcp.json                       # Deklaratif Firebase MCP sunucu tanımı
├── commands/                       # İnce slash command giriş noktaları
│   ├── doctor.md                   # /crashpilot:doctor
│   ├── triage.md                   # /crashpilot:triage
│   ├── rca.md                      # /crashpilot:rca
│   └── fix.md                      # /crashpilot:fix
├── skills/
│   └── crashpilot/
│       ├── SKILL.md                # Ana orkestrasyon, karar ağaçları ve iş akışı (<450 satır)
│       └── references/             # Bağlama göre yüklenen derin uzmanlık rehberleri
│           ├── platform-rules.md   # iOS (Swift/UIKit/SwiftUI) & Android (Kotlin/Coroutines/Compose)
│           ├── rca-template.md     # Kanıta dayalı RCA çıktı şablonu ve few-shot örnekler
│           ├── prioritization.md   # Blast Radius & Confidence değerlendirme rubriği
│           ├── testing-guide.md    # Mevcut test mimarisini algılama ve uyumlu test yazma kuralları
│           └── privacy.md          # PII redaksiyon ve güvenli müdahale sınırları
├── agents/                         # Uzmanlaşmış alt-ajan tanımları
│   ├── crash-investigator.md       # Stack trace + Git + Breadcrumb korelasyon ajanı
│   └── regression-validator.md     # Projeye uyumlu birim test üretimi ve doğrulama ajanı
├── scripts/                        # Yalnızca temel/hafif yardımcı araçlar
│   ├── discovery.js                # google-services.json, Info.plist ve test altyapısı tarayıcı
│   └── redact.js                   # Hafif regex tabanlı PII/Token maskeleme yardımcısı
├── fixtures/                       # Offline deneme ve CI testleri için anonim crash kayıtları
│   ├── android-null-pointer.json
│   └── ios-swift-force-unwrap.json
├── examples/                       # Örnek Android & iOS RCA raporları
├── tests/                          # Birim, dry-run ve PII redaksiyon testleri
├── package.json                    # "version": "0.1.0"
├── SECURITY.md
├── CONTRIBUTING.md
├── CHANGELOG.md                    # 0.1.0 başlangıç kaydı
├── LICENSE                         # MIT
└── README.md

```

---

## 4. `v0.1.0` Fonksiyonel Gereksinimler

### FR-1: Kurulum Doktoru, Proje Keşfi ve Yapılandırma (`/crashpilot:doctor`)

* **Kimlik Doğrulama & MCP Kontrolü:** Aktif `firebase login` oturumunu veya **Application Default Credentials (ADC)** yapılandırmasını ve Firebase MCP araç erişimini denetler.
* **Hafif Otomatik Keşif (`scripts/discovery.js`):**
* **Android:** `app/google-services.json` ve Gradle product flavor dizinlerini (`src/debug/`, `src/staging/`, `src/release/`) tarar.
* **iOS:** `.xcworkspace`, `.xcodeproj` ve `GoogleService-Info.plist` dosyalarını tespit eder.
* **Cross-Platform:** Flutter (`ios/` + `android/`), React Native ve Kotlin Multiplatform (KMP) alt hedeflerini tanır.
* **Çoklu Ortam Seçimi:** Birden fazla uygulama veya flavor bulunduğunda otomatik varsayım yapmaz; kullanıcıya tespit edilen `App ID` ve ortamları listeleyerek seçim yaptırır.


* **Opsiyonel Proje Yapılandırması (`.crashpilot.json`):** Kullanıcı isterse proje kökünde sade bir yapılandırma dosyasıyla tercihlerini sabitleyebilir:
```json
{
  "defaultFlavor": "prod",
  "criticalFlows": ["checkout", "auth", "startup"],
  "testing": {
    "framework": "auto",
    "mockingLibrary": "auto",
    "testCommand": "./gradlew testProdDebugUnitTest",
    "testDirectory": "auto"
  }
}

```



### FR-2: Skill Tabanlı Etki Alanı Triyajı (`/crashpilot:triage`)

Ajan, `crashlytics_get_report` verilerini ve `references/prioritization.md` rehberini kullanarak hataları **Blast Radius (Etki & Aciliyet)** ve **Confidence (Kanıt Düzeyi)** boyutlarıyla ayrı ayrı değerlendirir:

* **Blast Radius Değerlendirme Rubriği:**
* **Etkilenen Kullanıcı Paydası ($U$):** Ham event sayısı yerine benzersiz etkilenen kullanıcı oranını esas alır.
* **Sürüm Regresyonu ($R$):** Son yayınlanan sürümde ilk kez görülen veya önceki sürüme göre sıçrama yapan hataları öne çıkarır.
* **Artış İvmesi ($T$):** Son 24 saatteki yükseliş eğilimini değerlendirir.
* **Kritik Akış Önceliği ($F$):** Startup, Auth ve Ödeme/Checkout akışlarını etkileyen hatalar kanıt düzeyi henüz düşük olsa bile **P0** olarak işaretlenir.
* **Eksik Veri Şeffaflığı:** Firebase raporunda toplam aktif kullanıcı paydası yoksa yüzdelik tahmin yapılmaz; mutlak etkilenen kullanıcı sayısı gösterilir ve belirsizlik açıkça belirtilir.



### FR-3: Symbolicated Stack Trace Varsayımı ve Obfuscation Guardrail

* **Varsayılan Akış:** Firebase Crashlytics MCP'den gelen stack trace'lerin Gradle mapping veya Xcode dSYM yüklemesi sayesinde çözümlenmiş (okunabilir sınıf/metot/satır bilgisine sahip) olduğu kabul edilir; ajan doğrudan uygulama çerçevesini (in-app frame) yerel kod tabanında açar.
* **Obfuscation Guardrail (Koruma Kalkanı):** Eğer gelen stack trace'te gizlenmiş semboller (`a.b.c()`) veya `<redacted>` bellek adresleri tespit edilirse ajan satır numarası tahmin etmeyi durdurur ve kullanıcıya sorunu çözecek somut yapılandırma düzeltmesini sunar:
* *Android:* `firebaseCrashlytics { mappingFileUploadEnabled = true }` ayarı ve manuel `uploadCrashlyticsSymbolFile` komutu.
* *iOS:* `DEBUG_INFORMATION_FORMAT = dwarf-with-dsym` ayarı ve Crashlytics `upload-symbols` build phase script kontrolü.



### FR-4: Kanıta Dayalı RCA, Commit Korelasyonu ve Güven Skoru (`/crashpilot:rca <issue-id>`)

* **Resmi Firebase Rehberleri:** İnceleme sırasında Firebase MCP'nin `crashlytics_investigations_guide` ve `crashlytics_issues_guide` kaynaklarındaki en iyi pratikler uygulanır.
* **Crash-to-Commit Korelasyonu:** Yalnızca en son `git blame` satırına bakmak yerine; commit tarihini, ilgili sürümün yayın zamanını ve crash'in ilk görülme (`firstSeen`) zamanını karşılaştırarak hatayı başlatan asıl commit/PR'ı izole eder.
* **Kullanıcı Yolculuğu (Breadcrumb Reconstruction):** Event logları ve custom key'leri kronolojik sıraya dizerek kullanıcının çökme öncesindeki adımlarını özetler.
* **Evidence-Based RCA & Confidence Değerlendirmesi:** Rapordaki her iddia somut bir kanıt referansına bağlanır (Firebase Event ID, `Dosya:Satır`, `Commit Hash`, `Breadcrumb Zaman Damgası`) ve kanıtların tamlığına göre **Yüksek / Orta / Düşük** güven seviyesi gerekçeleriyle sunulur.

### FR-5: Projeye Uyumlu Yama, Adaptif Regresyon Testi ve Dry-Run (`/crashpilot:fix <issue-id> [--dry-run]`)

* **Mevcut Test Yapısına Tam Uyum (`references/testing-guide.md`):**
1. Ajan, hedef sınıfın bulunduğu modüldeki mevcut test dosyalarını inceler (ör. `UserRepositoryTest.kt` veya `CheckoutViewModelTests.swift`).
2. Projede hangi kütüphanelerin kullanıldığını otomatik tespit eder (JUnit4 vs JUnit5, MockK vs Mockito, Kotest, Coroutines `runTest`, XCTest vs Swift Testing) ve **mevcut mimariye, isimlendirme kurallarına ve assertion stiline birebir uyan** bir regresyon testi yazar.
3. Eğer `.crashpilot.json` içinde özel bir `testCommand` veya stil tercihi belirtilmişse doğrudan bu ayarları uygular.


* **Kesin `--dry-run` Kuralları:** `--dry-run` bayrağı verildiğinde hiçbir kaynak dosya değiştirilmez, test dosyası yazılmaz ve test çalıştırılmaz; yalnızca önerilen kod farkı (diff) ve test planı önizleme olarak gösterilir.
* **Human-in-the-Loop Onay Akışı:**
1. Kanıtlanmış RCA raporu, önerilen patch diff'i ve yazılacak test planı sunulur; kullanıcının kirli Git çalışma ağacı (`git status`) korunur.
2. **Açık kullanıcı onayı** alındıktan sonra yama ve test dosyası uygulanır.
3. Projenin test komutu çalıştırılır; test başarısız olursa sistem kesinlikle başarılı raporu vermez, hatayı analiz eder veya geri alma (revert) seçeneği sunar. **Otomatik `git commit` yapılmaz.**



### FR-6: Platform Destek Matrisi

| Platform | `v0.1.0` Destek Kapsamı |
| --- | --- |
| **Native Android (Kotlin / Java)** | Tam destek (Auto-Discovery, RCA, Commit Korelasyonu, Patch & Mevcut Test Yapısına Uyumlu Gradle Test E2E) |
| **Native iOS (Swift / Obj-C)** | Tam destek (Auto-Discovery, RCA, Commit Korelasyonu, Patch & Mevcut Test Yapısına Uyumlu Xcode Test E2E) |
| **Flutter** | Proje keşfi (`ios/` & `android/` yapılandırma ve App ID tespiti) |
| **React Native** | Proje keşfi (native `ios/` & `android/` yapılandırma ve App ID tespiti) |
| **Kotlin Multiplatform (KMP)** | Android ve iOS hedef keşfi |

### FR-7: Çevrimdışı Fixture Modu

* Kullanıcılar Firebase hesabı bağlamadan CrashPilot'ı yerel kod tabanlarında deneyebilir:
```bash
/crashpilot:rca --fixture android-null-pointer

```


* `fixtures/` altındaki anonimleştirilmiş Crashlytics payload'ları hem hızlı deneme hem de CI regresyon testleri için kullanılır.

---

## 5. Güvenlik, Gizlilik ve Açık Kaynak Kalite Standartları

* **Deterministik PII Redaksiyonu (`scripts/redact.js`):** Crashlytics event logları, custom key'ler ve hata mesajları raporlara veya test fixture'larına girmeden önce e-posta, telefon, IP, JWT ve Bearer token desenleri `[REDACTED]` ile maskelenir. Üretim verisinden türetilen gerçek kullanıcı verileriyle test fixture'ı oluşturulmaz.
* **Komut ve Dosya Güvenliği:** Tüm dosya işlemleri proje kök diziniyle sınırlandırılır; Git ve test komutlarında shell injection riskini önleyen güvenli argüman yapıları kullanılır.
* **Açık Kaynak Kalite Paketi:** GitHub Actions CI (Lint, birim testleri, `--dry-run` koruma testleri, PII redaksiyon testleri ve fixture E2E testleri), Dependabot, CodeQL, `SECURITY.md`, `CONTRIBUTING.md`, `CHANGELOG.md` ve Issue/PR şablonları.

---

## 6. `v0.1.0` Geliştirme Sırası ve Yayın Çıkış Kriterleri

1. **Aşama 1 — Foundation:** `.claude-plugin/plugin.json`, `.mcp.json`, `package.json`, `commands/*.md` giriş noktaları ve canlı Firebase MCP araç/rehber doğrulaması.
2. **Aşama 2 — Minimal Utilities:** `scripts/discovery.js` (ortam + test altyapısı keşfi), `scripts/redact.js` ve bunların birim testleri.
3. **Aşama 3 — Deep Skill & Reference Architecture:** `skills/crashpilot/SKILL.md` ve `references/` (`platform-rules.md`, `rca-template.md`, `prioritization.md`, `testing-guide.md`, `privacy.md`) + `agents/` tanımları.
4. **Aşama 4 — End-to-End Validation:**
* Gerçek bir Android `NullPointerException` kaydının yerel Kotlin dosyasına bağlanması, sorumlu commit'in bulunması, mevcut proje test kütüphanesine uygun regresyon testi yazılması ve Gradle test koşusunun yeşil geçmesi.
* Gerçek bir iOS Swift crash kaydının yerel `.swift` dosyasına bağlanması, mevcut Xcode test yapısına uygun regresyon testi yazılması ve `xcodebuild test` ile doğrulanması.
* PII içeren payload'ların `redact.js` katmanından sıfır sızıntıyla geçtiğinin doğrulanması.



---

## 7. İleri Fazlar ve Uzun Vadeli Ürün Yol Haritası (`v0.2.0` -> `v1.0.0`)

`v0.1.0` çekirdeği kanıtlandıktan sonra CrashPilot'ı uçtan uca bir **AI Mobile Reliability Engineering** platformuna dönüştürecek ileri faz özellikleri aşağıda planlanmıştır:

### Faz 2 (`v0.2.0`) — Derin Stabilite İstihbaratı & Ekip Hafızası

* **ANR & iOS Watchdog (`0x8badf00d`) Guardrail Modu:** Android ANR (`Input dispatching timed out`, `Broadcast of Intent`) ve iOS Watchdog sonlandırmalarında ajanın doğrudan kod değiştirmesini yasaklayan koruma kalkanı. Tüm thread dump ağacını analiz ederek **Main Thread Blocker Raporu** üretir; senkron disk/veritabanı (Room, CoreData, UserDefaults) veya ağ çağrılarını, lock çakışmalarını ve cihaz/OS dağılımını ortaya koyarak asenkron mimariye (Kotlin Coroutines `Dispatchers.IO`, Swift Structured Concurrency / Actor izolasyonu) geçiş planını geliştiricinin onayına sunar.
* **İki Yönlü Ekip Hafızası (Firebase Notes Sync):** İnceleme başlamadan önce `crashlytics_list_notes` ile mevcut ekip notlarını okuyarak mükerrer çalışmayı önler; RCA tamamlandığında kullanıcı onayıyla kök neden özetini ve ilgili commit hash'ini `crashlytics_create_note` üzerinden doğrudan Firebase Console'daki issue'ya işler.
* **Regression Fingerprint & Gürültü Filtreleme:** Farklı cihaz ve Android/iOS sürümlerinden gelen ama aynı exception, aynı uygulama metodu, aynı stack trace imzası ve benzer kullanıcı yolculuğuna sahip duplicate issue'ları tek bir kök neden başlığında birleştirir.
* **Cihaz, OEM ve Bellek Baskısı (OOM) Anomali Analizi:** Hatanın Samsung (OneUI), Xiaomi (MIUI/HyperOS) veya Oppo gibi üreticilerin arka plan kısıtlamalarından mı yoksa çökme anındaki düşük boş RAM/disk koşullarından mı kaynaklandığını ayırt eder.

### Faz 3 (`v0.3.0`) — Sürüm Karar Kapısı, Zamanlanmış Raporlar ve CI/CD Otomasyonu

* **Release Gatekeeper (`/crashpilot:audit <version>`):** Staged rollout sırasında belirtilen sürümün *crash-free users*, *crash-free sessions* ve örneklem büyüklüğünü bir önceki kararlı sürümle kıyaslayarak veri destekli **`SHIP`**, **`HOLD`** veya **`ROLLBACK`** karar önerisi sunar *(mağazadan otomatik geri çekme yapmaz, karar desteği sağlar)*.
* **Çift Modlu Canlı İzleme (`/crashpilot:watch <version>`):**
* **Interactive Watch:** Aktif Claude Code oturumu boyunca yeni sürümün stabilitesini periyodik olarak denetler.
* **Standalone Watch & Zamanlanmış Raporlama (Cron / GitHub Actions):** Oturum kapalıyken yerel daemon, cron veya CI pipeline üzerinden belirli saatlerde (ör. her sabah 09:00) ve anlık CLI çağrılarıyla (`npx crashpilot report --last 6h`) son 24 saatin crash & ANR özetini üretir; Slack, Discord, Microsoft Teams webhook'larına veya doğrudan repo içindeki `CRASH_REPORT.md` dosyasına aktarır.


* **GitHub & GitLab Otomatik Issue / Draft PR Üretimi:** Onaylanan RCA raporlarını ve doğrulanmış kod yamalarını `gh` / `glab` CLI aracılığıyla standart RCA şablonuyla ekip içi Issue veya Draft Pull Request olarak açar.

### Faz 4 (`v1.0.0`) — Çoklu AI Ajan Ekosistemi & Tam Çapraz Platform Desteği

* **Multi-IDE & Multi-Agent Adaptörleri:** Çekirdek `references/` ve hafif `scripts/` katmanı korunarak diğer AI kodlama ortamları için resmi entegrasyon paketleri yayınlanır:
* **Cursor:** `.cursor/mcp.json` ve `.cursor/rules/crashpilot.mdc` kural dosyaları.
* **Antigravity:** `~/.gemini/antigravity/mcp_config.json` ve `.agent/workflows/daily-crash-triage.md` iş akışları.


* **Tam Cross-Platform RCA & Fix Desteği:** `v0.1.0`'da keşif düzeyinde desteklenen **Flutter (Dart)**, **React Native (Hermes/Metro)** ve **Kotlin Multiplatform (KMP)** projeleri için tam stack trace eşleştirme ve regresyon testi üretimi eklenir.

---
