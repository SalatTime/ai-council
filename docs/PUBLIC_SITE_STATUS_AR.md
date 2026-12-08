# حالة الموقع العام — AI Council

## العنوان العام

https://ai-council-site.scriblith.workers.dev

## نطاق النشر

هذا النشر موقع ثابت فقط. يخدم Cloudflare Workers Static Assets الملفات الموجودة في `web/` عبر Worker باسم `ai-council-site`، باستخدام `wrangler.site.toml` فقط.

- `workers_dev = true`، ولا نطاق مخصص ولا route.
- `html_handling = "auto-trailing-slash"` لتطبيع مسارات HTML.
- `not_found_handling = "none"`: أي مسار غير موجود يعيد 404، دون SPA fallback أو صفحة 404 من الأصول.
- `run_worker_first = false`: تُخدم الأصول أولًا. لا يعمل Worker إلا للمسارات غير المطابقة، ويعيد 404 ثابتًا.
- `worker/site.js` لا يحتوي أي مسار API، ولا D1، ولا Workers AI، ولا service binding، ولا أسرار بيئة، ولا اتصال شبكي.
- لا توجد Service Worker أو تخزين PWA أو إعادة توجيه إلى خدمات خلفية.
- البيانات الوصفية العامة (canonical وOpenGraph والوصف والأيقونة والـ manifest) محلية أو نسبية، ولا تضيف طلبات إلى خدمات خارجية.

## مجموعة الأصول والتحقق منها

مجموعة النشر هي كامل المجلد `web/`، وليس قائمة انتقائية. لا يوجد `include` أو `exclude` ولا ملف `.assetsignore` يحذف أصول الموقع. الملفات المرجعية الأساسية هي:

- `index.html`
- `styles.css`
- `app.js`
- `favicon.svg`
- `manifest.webmanifest`

اختبار `tests/site-worker-config.test.js` يستخرج كل مرجع محلي في `href` و`src` من `index.html`، ويتحقق من وجوده داخل `web/`، ويرفض أي مرجع يخرج عن مجلد الأصول. كما يتحقق من أيقونة الـ manifest ومن عدم وجود `.assetsignore` يحذف ملفًا مرجعيًا. شغّله بـ:

```sh
npm run site:check
```

## تجاوز نوع محتوى manifest

يوجد `web/_headers` كبيانات نشر يستهلكها Wrangler من داخل `web/`، وليس كملف يُخدم للزائر. يضبط هذا الملف مسارًا واحدًا فقط، `/manifest.webmanifest`، على النوع `application/manifest+json` مع `X-Content-Type-Options: nosniff`. بذلك يتجاوز نوع `application/octet-stream` الافتراضي الذي كان يُعاد للملف.

`web/_headers` ليس أصلًا عامًا ولا رابطًا في المتصفح: لا يُشار إليه في `index.html` ولا في `app.js` ولا في أيقونات الـ manifest. تتعامل اختبارات سلامة الأصول معه كبيانات وصفية خاصة، وتبقى نسخته داخل `web/` حتى يقرأها Wrangler أثناء النشر.

## سجل النشر والتحقق — 8 ديسمبر 2026

- الموقع العام: https://ai-council-site.scriblith.workers.dev
- Worker: `ai-council-site`
- الإصدار النشط: **5** — `a4ae77d9-dd89-4be8-b4c3-070d0f445bd5`
- Deployment ID: `91ba8914-ffa9-4fe0-9934-178d12545eaf`
- وقت النشر: `2026-12-08T00:53:11Z` — 100% من الحركة موجّهة إلى الإصدار 5.
- ملف إعداد النشر في المستودع: `wrangler.site.toml`.
- manifest الإصدار 5 يتضمن الملفات الستة العامة داخل `web/`: `app.js` و`favicon.svg` و`index.html` و`manifest.webmanifest` و`site-status.json` و`styles.css`.
- `web/_headers` ملف بيانات وصفية خاص يُقرأ أثناء النشر ولا يُقدّم كأصل للزائر. Cloudflare version metadata تؤكد أن القاعدة المطبقة على `/manifest.webmanifest` تضبط `Content-Type: application/manifest+json` و`X-Content-Type-Options: nosniff`.
- إعداد الأصول: `html_handling=auto-trailing-slash`، و`not_found_handling=none`، و`run_worker_first=false`، ولا توجد bindings.
- Worker يعيد 404 ثابتًا للمسارات غير المطابقة فقط؛ لا توجد API أو D1 أو OIDC أو Workers AI أو أسرار أو استدعاءات نماذج.

### فحص الإصدار الرابع قبل إصلاح MIME

فحص HTTP ومتصفح حقيقي للإصدار 4 أكد:
- `/` و`/app.js` و`/styles.css` و`/favicon.svg` و`/manifest.webmanifest` و`/site-status.json` أعادت 200، وكانت الأجسام الستة مطابقة لملفات المصدر.
- نوع `manifest.webmanifest` كان `application/octet-stream`؛ لذلك أضيفت قاعدة `web/_headers` ونُشرت في الإصدار 5.
- تحويل `/index.html` إلى `/` (307) وصفحة 404 عربية للمسارات غير الموجودة عملا كما هو مقصود.
- JavaScript اشتغل؛ التنقل بين الشاشات، تبديل المظهر، حفظ التفضيل المحلي، وعرض حالة الخلفية عملت.
- ملف JavaScript لا يحتوي على `fetch` أو WebSocket أو XHR أو EventSource أو sendBeacon.

### فحص الإصدار الخامس — HTTP ومتصفح حقيقي

فحص خارجي مستقل في الفترة `2026-12-08T00:54:36Z–00:55:33Z` بعد نشر الإصدار 5 أكد:
- `HEAD` و`GET /manifest.webmanifest` أعادا **200** مع `Content-Type: application/manifest+json` و`X-Content-Type-Options: nosniff`، بما في ذلك طلب cache-buster. جسم الملف 528 بايت ومطابق تمامًا لملف المصدر.
- المسارات `/` و`/app.js` و`/styles.css` و`/favicon.svg` و`/site-status.json` أعادت **200**، ومحتوى كل ملف مطابق لنسخته في الفرع.
- المسار غير الموجود أعاد **404** بصفحة HTML عربية من Worker الثابت.
- في متصفح حقيقي على `/?v=5`: نفّذ JavaScript، وعملت كل روابط التنقل وتبديل الثيم والحفظ المحلي، وظهرت حالة الخدمات الخلفية غير الجاهزة بدل نص الانتظار.
- لا توجد طلبات شبكة أو استدعاءات نماذج من JavaScript؛ لقطة الحالة المضمّنة تعلن `apiReady=false` و`councilReady=false` و`liveProviderCalls=disabled`.


## ما هو غير منشور

- الخادم الخلفي و`/v1/respond` و`/v1/council/stream` غير منشورة في هذا الموقع.
- OIDC والمصادقة غير مضبوطة.
- D1 غير مرتبطة، ولا migrations ولا قراءات أو كتابات.
- استدعاء النماذج والاستدلال (Workers AI أو أي مزود) غير منشور.
- لا مفاتيح API ولا أسرار ولا فوترة أو تغييرات خطة.

## الإصدار المسجل

الإصدار الحالي موثق أعلاه برقم 5 ومعرّف النشر. لا يُستنتج رقم الإصدار من `package.json`؛ رقم التطبيق `0.6.0` مستقل عن رقم Cloudflare Worker.

## إعادة نشر يدوية آمنة

من جذر المستودع، بعد تسجيل الدخول بحساب Cloudflare المجاني:

```sh
npx wrangler@4.171.0 deploy --config wrangler.site.toml
```

لا تستخدم هذا الأمر لنشر `wrangler.staging.toml` أو أي إعداد D1. إذا طلبت Cloudflare بطاقة أو ترقية أو خطة مدفوعة، توقف.
