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
- الإصدار النشط: **4** — `1c82bff1-5e21-4423-a61c-f2159eefd2f2`
- Deployment ID: `59d5a252-b355-4ee3-90b8-fd682920c1c9`
- وقت النشر: `2026-12-08T00:44:11Z` — 100% من الحركة موجّهة إلى الإصدار 4.
- ملف إعداد النشر في المستودع: `wrangler.site.toml`.
- manifest الإصدار 4 يتضمن الملفات الستة الموجودة في `web/`: `app.js` و`favicon.svg` و`index.html` و`manifest.webmanifest` و`site-status.json` و`styles.css`.
- إعداد الأصول: `html_handling=auto-trailing-slash`، و`not_found_handling=none`، و`run_worker_first=false`، ولا توجد bindings.
- تم إصلاح نقص manifest الذي تسبب سابقًا في 404 على `/app.js` و`/site-status.json` بإرفاق manifest كامل في الإصدار 4.

### ما تحقق في فحص الإصدار السابق

فحص HTTP وواجهة المتصفح للإصدار 3 في 8 ديسمبر أكد:
- `/` و`/styles.css` و`/app.js` و`/site-status.json` أعادت 200، وكانت الأجسام مطابقة لملفات المصدر وقت الفحص.
- JavaScript اشتغل؛ التنقل بين الشاشات وتبديل المظهر والحفظ المحلي عملت.
- شارة الحالة عرضت أن الموقع منشور لكن الخلفية غير جاهزة.
- لم يحتوِ ملف JavaScript المقدم على طلبات `fetch` أو WebSocket أو XHR.

الإصدار 4 أُعيد نشره بعد ذلك ليضيف بيانات canonical/OpenGraph والأيقونة وملف manifest. يجب أن يُعاد اختبار هذه المسارات بعد الإصدار 4؛ نجاح الإصدار 3 لا يغني عن فحص الإصدار الأحدث.


## ما هو غير منشور

- الخادم الخلفي و`/v1/respond` و`/v1/council/stream` غير منشورة في هذا الموقع.
- OIDC والمصادقة غير مضبوطة.
- D1 غير مرتبطة، ولا migrations ولا قراءات أو كتابات.
- استدعاء النماذج والاستدلال (Workers AI أو أي مزود) غير منشور.
- لا مفاتيح API ولا أسرار ولا فوترة أو تغييرات خطة.

## الإصدار المسجل

الإصدار الحالي موثق أعلاه برقم 4 ومعرّف النشر. لا يُستنتج رقم الإصدار من `package.json`؛ رقم التطبيق `0.6.0` مستقل عن رقم Cloudflare Worker.

## إعادة نشر يدوية آمنة

من جذر المستودع، بعد تسجيل الدخول بحساب Cloudflare المجاني:

```sh
npx wrangler@4.171.0 deploy --config wrangler.site.toml
```

لا تستخدم هذا الأمر لنشر `wrangler.staging.toml` أو أي إعداد D1. إذا طلبت Cloudflare بطاقة أو ترقية أو خطة مدفوعة، توقف.
