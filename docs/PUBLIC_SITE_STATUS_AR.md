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

## ملاحظة حالة مؤقتة — 8 ديسمبر 2026

الفحص القرائي للموقع المنشور أظهر أن `/` و`/styles.css` يعيدان 200، بينما `/app.js` و`/site-status.json` يعيدان 404 بالنص `Not Found` من Cloudflare. النسخة المنشورة من `index.html` تطابق المستودع وتشير إلى `./app.js`، وملف `web/app.js` موجود ومتتبع في Git. لذلك السبب هو أن مجموعة الأصول المرفوعة إلى النشر الحالي تضم `index.html` و`styles.css` وتفتقد `app.js` و`site-status.json`، وليس أن المصدر ينقصه الملف. ملف `site-status.json` غير مرجعي لأن الحالة مضمّنة داخل `index.html`، لكن غيابه يؤكد نقص مجموعة الأصول. الإعداد `wrangler.site.toml` هنا يرفع كامل `web/`، واختبار سلامة الأصول يمنع تكرار النقص. لم يُنفذ نشر جديد من هذه المراجعة.

## ما هو غير منشور

- الخادم الخلفي و`/v1/respond` و`/v1/council/stream` غير منشورة في هذا الموقع.
- OIDC والمصادقة غير مضبوطة.
- D1 غير مرتبطة، ولا migrations ولا قراءات أو كتابات.
- استدعاء النماذج والاستدلال (Workers AI أو أي مزود) غير منشور.
- لا مفاتيح API ولا أسرار ولا فوترة أو تغييرات خطة.

## الإصدار الحالي

لا يسجل سياق هذه المراجعة إصدار النشر الحالي للموقع، لذلك لا نذكر رقمًا غير مؤكد. إصدار المستودع في `package.json` هو `0.6.0`، لكنه لا يثبت وحده إصدار الموقع المنشور.

## إعادة نشر يدوية آمنة

من جذر المستودع، بعد تسجيل الدخول بحساب Cloudflare المجاني:

```sh
npx wrangler@4.171.0 deploy --config wrangler.site.toml
```

لا تستخدم هذا الأمر لنشر `wrangler.staging.toml` أو أي إعداد D1. إذا طلبت Cloudflare بطاقة أو ترقية أو خطة مدفوعة، توقف.
