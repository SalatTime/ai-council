# Cloudflare Worker Runtime — حالة التنفيذ

## نقطة الدخول

`worker/index.js` هي نقطة الدخول المستهدفة لـ Cloudflare Workers. تربط:
- `createCouncilGateway`
- `D1ProviderRepository`
- `D1QuotaLedger`
- `D1AuditLogger`
- `D1SecretStore`

## الوضع الحالي

- `GET /health` يعرض أن التطبيق في وضع scaffold وأن الموصلات الحية معطلة.
- `POST /v1/respond` يتطلب D1 binding و`COUNCIL_ACCESS_TOKEN` سريًا على الخادم؛ أي نقص يؤدي إلى 503 Fail Closed.
- جميع adapters في نقطة الدخول ترجع `LIVE_CONNECTORS_DISABLED` قبل أي إرسال شبكي.
- لا توجد مفاتيح API أو موارد Cloudflare أو قواعد D1 فعلية تم إنشاؤها.
- المصادقة الحالية رمز Bearer خادمي خاص بالاختبار، لا يجوز تضمينه في APK. قبل APK عام يجب اعتماد نظام جلسات مستخدمين قصير العمر (OIDC/session auth) بدل مفتاح مشترك داخل التطبيق.

## قاعدة البيانات

`migrations/0002_worker_runtime.sql` تضيف، وتضيف `migrations/0003_current_quota_window.sql` حدود بداية/نهاية نافذة الحصة:
- كتالوج النماذج مع model family وadapter والمهام التي يدعمها.
- اسم ربط secret binding فقط؛ لا تحفظ قيمة السر في D1.
- سجل تدقيق لا يخزن prompt أو API key.
- تأكيد أن حجز الحصة يقع داخل النافذة الزمنية الحالية نفسها؛ لا يعاد استخدام نافذة يومية قديمة لمجرد أن أدلة الحصة لم تنته بعد.

`migrations/0001_quota_ledger.sql` يضيف حجزًا ذريًا، وتضيف `0002` كتالوج النماذج وسجل التدقيق واسم ربط السر، وتضيف `0003` فحص نافذة الحصة الحالية.

## تجهيز النشر — غير منفذ

`wrangler.example.toml` قالب فقط. لا تنسخه أو تنشره قبل:
1. التحقق من أن حساب Cloudflare يعرض Workers Free دون بطاقة.
2. إنشاء قاعدة D1 واحدة على الخطة المجانية فقط.
3. استبدال معرف قاعدة D1 بمعرف حقيقي من الحساب.
4. تطبيق migrations واختبارها على D1 الفعلي.
5. تثبيت أسرار الخادم بعد تجهيز المصادقة، دون وضعها في GitHub.

لا تضف بطاقة ولا تنتقل إلى Workers Paid. إذا طلبت لوحة Cloudflare بطاقة أو ترقية فتوقف.


## اختبارات الحالة الحالية

آخر تشغيل CI: **55 اختبار Node و16 اختبار SQLite ناجح**. شملت الاختبارات مدخل Worker المعطل، سجل D1 المزيف، الحجز الذري في SQLite، منع نافذة الحصة القديمة، وفشل المصادقة/الفوترة المغلقة.

هذه نتائج Offline ومحاكاة D1-compatible فقط؛ لا تعني نجاح ربط Cloudflare D1 الفعلية أو نشر Worker.
