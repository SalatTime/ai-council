# AI Council

A multi-model deliberation system designed around independent analysis, adversarial critique, evidence checks, and human-led decisions.

## Non-negotiable operating rule: FREE ONLY

A provider may be called only while its free allowance is positively verified as available.

- Stop the provider when its daily free quota, free trial, or other free allowance is exhausted or expires.
- Never upgrade, purchase credits, auto-recharge, or fall back to a paid model.
- If quota status, reset timing, or billing status is unknown or stale, fail closed and do not dispatch.
- Resume only after the provider's free allowance is positively re-verified.
- Never treat another provider or model family as the identity of a stopped engine.

## Project status

The repository now contains a tested Free-Only gateway, D1 quota controls, an OIDC verifier, quarantined provider adapters, a staging Worker scaffold, and a merged four-stage server-side SSE Council orchestrator behind the same quota and approval gates. A P2 draft branch additionally integrates an authenticated frontend SSE client and a default-disabled native Auth0 bridge, plus an isolated, disabled, and unwired Durable Object session-log prototype. Nothing in that branch is deployed or activated, telemetry is disabled/no-op (no PostHog), and live provider calls remain disabled until account-specific free quota, billing, privacy, authentication, and staging requirements are verified.

API keys and other secrets must never be committed to this repository, exposed in client applications, or included in logs.


## Permanent project decisions

- [Decision log](docs/PROJECT_DECISIONS_AR.md)
- [Free Provider Registry policy](docs/FREE_PROVIDER_REGISTRY_AR.md)
- [Provider registry data](registry/providers.json)

The registry starts fail-closed: newly discovered providers are quarantined as `BILLING_RISK` until official evidence and human approval are recorded.

- [Project roadmap and current implementation status](docs/ROADMAP_AR.md)
- [Council SSE orchestration endpoint and safety model](docs/COUNCIL_STREAMING_AR.md)
- [شريحة P6 المحلية بمحرك Mock عبر بوابة الحصة والتسوية](docs/P6_LOCAL_MOCK_VERTICAL_SLICE_AR.md)
- [تكامل البحث عبر الويب، دفتر Tavily، وبوابات Free-Only](docs/WEB_SEARCH_INTEGRATION_AR.md)

- [Phase 1 free-only provider onboarding audit, evidence notes, and owner-side checklist](docs/PROVIDER_ONBOARDING_PHASE1.md)

- [Free hosting decision: Cloudflare Workers + D1](docs/HOSTING_DECISION_AR.md)

- [Cloudflare Worker runtime scaffold and activation checklist](docs/WORKER_RUNTIME_AR.md)
- [Cloudflare Worker configuration template](wrangler.example.toml) (placeholder only; do not deploy before free account verification)
- [Isolated D1 staging and concurrency test plan](docs/D1_STAGING_TEST_PLAN_AR.md) (separate database only; no Worker deployment)


- [Auth0 Free OIDC setup guide (manual, not configured)](docs/AUTH0_FREE_SETUP_AR.md)

- [واجهة AI Council العربية](web/index.html) — واجهة التطوير تضم غرفة الأوامر مع عميل بحث SSE، لكن البحث والمصادقة يظلان مغلقين افتراضيًا حتى إعداد Worker وOIDC وإثبات حصة البحث المجانية. راجع `docs/WEB_SEARCH_INTEGRATION_AR.md`.
- [تصميم وتنفيذ دفتر حصص Neurons](docs/NEURON_QUOTA_DESIGN_AR.md) — وحدة micro_neurons، تثبيت أسعار النموذج داخل الحجز، والتحقق الذري من التسوية.
- [قواعد تصميم الشاشات واختبارها](tests/ui-responsive.test.js) — RTL، هواتف بعرض 320px فأكثر، الأجهزة اللوحية، والحواسيب والشاشات العريضة.
- [دليل المصفوفة المتجاوبة والفحص البصري](docs/UI_RESPONSIVE_GUIDE_AR.md) — أحجام العرض المستهدفة ومعايير قبول الواجهة قبل النشر.

## معاينة الواجهة محليًا

يمكن فتح الواجهة دون تثبيت مكتبات إضافية:

```sh
cd web
python3 -m http.server 4173
```

ثم افتح `http://localhost:4173` في المتصفح. هذه معاينة محلية؛ لا يوجد تسجيل دخول أو API متصل حتى الآن. المسودات تحفظ في تخزين المتصفح على الجهاز فقط.

## بناء APK تجريبي لأندرويد

الواجهة الحالية يمكن حزمها كتطبيق Android محلي عبر Capacitor. هذا غلاف WebView للواجهة فقط: لا backend، ولا API، ولا auth، ولا استدعاء نماذج، ولا مفاتيح أو أسرار داخل APK.

المتطلبات: Node.js 22+ وJDK 21 وAndroid SDK Platform 36 وBuild-Tools 36.0.0.

```sh
npm ci
npm run android:sync
npm run android:build:debug
```

ملف APK الناتج:

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

يوجد أيضًا workflow مجاني على GitHub-hosted runners في `.github/workflows/android-debug-apk.yml`، ويرفع APK كـ artifact باسم `ai-council-debug-apk`. التفاصيل والقيود وخطوات استكشاف الأخطاء في [دليل بناء APK](docs/ANDROID_APK_BUILD_AR.md).

