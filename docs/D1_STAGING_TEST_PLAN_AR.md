# اختبار D1 staging المعزول — 5 ديسمبر 2026

## الحدود الأمنية

هذه البيئة منفصلة تمامًا عن قاعدة المستخدم الفعلية `ai-council-db`.

- أنشئ قاعدة D1 جديدة باسم `ai-council-staging` فقط.
- لا تنسخ بيانات قاعدة الإنتاج إليها.
- لا تستخدم `wrangler.example.toml` لهذا الإجراء؛ فهو يشير إلى قاعدة المشروع الفعلية.
- استخدم `wrangler.staging.example.toml` فقط لتطبيق migrations على قاعدة الاختبار.
- لا تنشر Worker، ولا تنشئ مزود API أو سرًا، ولا تستدعِ أي مزود نماذج.
- إذا طلبت لوحة Cloudflare إضافة بطاقة أو ترقية الخطة، توقف ولا تكمل.

## 1. إنشاء قاعدة staging مستقلة

من لوحة Cloudflare افتح D1 وأنشئ قاعدة جديدة باسم:

`ai-council-staging`

أو عبر Wrangler بعد تسجيل الدخول:

```sh
npx wrangler d1 create ai-council-staging
```

هذا الأمر ينشئ قاعدة D1 بعيدة جديدة. انسخ UUID الذي يعرضه Cloudflare، ثم ضع ذلك المعرف فقط في `database_id` داخل `wrangler.staging.example.toml` بدل النص الوهمي. لا تغيّر اسم القاعدة، ولا تضع معرف `ai-council-db` هنا.

مرجع Cloudflare الرسمي: [إنشاء قاعدة D1 وأوامر Wrangler](https://developers.cloudflare.com/d1/wrangler-commands/).

## 2. تطبيق migrations على staging فقط

من مجلد المشروع، بعد استبدال UUID، نفّذ:

```sh
npx wrangler d1 migrations apply ai-council-staging --remote --config wrangler.staging.example.toml
npx wrangler d1 migrations list ai-council-staging --remote --config wrangler.staging.example.toml
```

ينبغي أن تظهر migrations من `0001` إلى `0009` مطبقة. migration `0009_resource_quota_units.sql` تضيف وحدات `tokens` و`micro_neurons` وتثبت أسعار الإدخال والإخراج داخل كل حجز؛ لا تكتفِ بتطبيقها على قاعدة الإنتاج. لا تستخدم `--local` هنا؛ المقصود اختبار D1 البعيدة المنفصلة. أمر التطبيق يحتفظ بنسخة احتياطية لكل migration بحسب توثيق Cloudflare.

## 3. صلاحية API محدودة لتشغيل اختبار التزامن

أنشئ Cloudflare API Token محدودًا للحساب الذي توجد به قاعدة staging، وبصلاحيات `D1 Metadata Read` و`D1 Read` و`D1 Write` فقط، مع تقييد الموارد إلى حساب Cloudflare الذي يحتوي قاعدة staging. لا تستخدم Global API Key ولا تضع الرمز في المستودع أو ملف TOML.

اضبط متغيرات البيئة في جلسة الطرفية فقط:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`
- `CLOUDFLARE_D1_STAGING_DATABASE_ID`

الاختبار يتحقق أولًا من أن اسم قاعدة البيانات التي يشير إليها UUID هو `ai-council-staging` بالضبط، ويرفض أي قاعدة أخرى قبل إنشاء بيانات اختبار.

مرجع واجهة D1 API الرسمية: [Query D1 Database](https://developers.cloudflare.com/api/resources/d1/subresources/database/methods/query/).

## 4. تنفيذ الاختبار

```sh
node scripts/run-d1-staging-concurrency.js
```

ينفذ الاختبار مجموعتين من 12 طلب SQL متزامنًا على مزودين اصطناعيين منفصلين: الأولى بوحدة tokens، والثانية بوحدة micro_neurons، وكل مجموعة موزعة على نافذتين للحصة. كما ينشئ نموذجًا اصطناعيًا بمعدلات 5,500 و36,400 micro_neurons لكل توكن إدخال/إخراج.

1. نجاح حجز واحد فقط في مجموعة tokens، ونجاح حجز واحد فقط في مجموعة micro_neurons، بينما بقية الحجوزات تتلقى قفل `QUOTA_RESERVATION_PENDING_RECONCILIATION`.
2. أن القفل يمتد عبر نافذتي حصة مختلفتين لكل وحدة ولا يسمح بحجزين متزامنين لنفس المزود.
3. أن تحويل حجز tokens إلى `unknown` يحتفظ بالتوكنات المحجوزة، ويوقف المزود، ويكتب حدث تدقيق واحدًا.
4. أن D1 ترفض تسوية Neurons بمبلغ لا يطابق أسعار الإدخال والإخراج المثبتة، وتبقي الحجز سليمًا بعد رفض المعاملة.
5. أن التسوية الصحيحة تحسب 120,200 micro_neurons لعدد 2 input tokens و3 output tokens، وتحرر الحجز وتكتب الاستخدام الخام وسجل التدقيق.
6. أن تجاوز حصة Neurons يوقف المزود حتى عندما يظل عدد التوكنات الخام داخل تقديره.

بعد الاختبار يحذف السكربت صفوف المزود الاصطناعي وسجلاته ونوافذه فقط. لا يحذف قاعدة D1 ولا migrations ولا أي صفوف أخرى. لا تنفذ الاختبار على قاعدة غير مخصصة للتجربة.

## حدود هذا الاختبار

هذا اتصال حقيقي بواجهة D1 API على قاعدة staging منفصلة، ويختبر SQL ومحفزات D1 البعيدة بالتزامن. لكنه لا يثبت بعد تشغيل Worker على شبكة Cloudflare، أو سلوك Cron بعد توقف Worker، أو تكامل OIDC حي، أو إلغاء طلب مزود خارجي. لا يوجد في هذا الاختبار أي استدعاء API لمزود نماذج.

## الاختبار المحلي

يوجد اختبار تزامن مستقل في `tests/test_quota_concurrency.py` يستخدم عدة اتصالات SQLite متزامنة ونافذتي حصة. إنه اختبار ضغط محلي مفيد، لكنه ليس بديلًا عن اختبار D1 البعيدة أعلاه.
