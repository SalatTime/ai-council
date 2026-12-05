# خطة اختبار D1 staging المعزول — تحديث 5 ديسمبر 2026

## الحالة الفعلية

- قاعدة D1 باسم `ai-council-staging` أنشأها المالك في حساب Cloudflare الموجود نفسه، وتم التحقق عبر القراءة من أن معرّفها يطابق ملف إعداد Worker التجريبي.
- قاعدة `ai-council-db` الإنتاجية موجودة في الحساب نفسه. لم تُطبق migrations 0007–0009 عليها.
- قاعدة staging لم تتلقَّ migrations أو علامة الحماية حتى الآن. لم يُنشر Worker ولم تُنفذ اختبارات D1 البعيدة.
- لا يوجد مزود نشط أو استدعاء API نموذج أو إعداد فوترة أو مسار مدفوع.

## قرار الأمان: إلغاء مسار D1 API Token

الخطة القديمة في هذه الوثيقة كانت تطلب إنشاء Cloudflare API Token بصلاحية D1 Write لتشغيل `scripts/run-d1-staging-concurrency.js`. **هذا المسار لم يعد معتمدًا لهذا الحساب** لأن قاعدة الإنتاج موجودة في الحساب نفسه، ولم نثبت وجود صلاحية كتابة محصورة بقاعدة staging وحدها.

لذلك:

- لا تنشئ Cloudflare API Token بصلاحية D1 Write لهذا الاختبار.
- لا تشغّل `scripts/run-d1-staging-concurrency.js` على الحساب الحالي.
- لا تمنح ChatGPT أو GitHub صلاحية D1 Write أو Workers Editor/Admin.
- لا تستخدم Cloudflare REST API أو Wrangler لتطبيق migrations على قاعدة الإنتاج.

البديل المعتمد هو بوابة Worker معزولة، موضحة في PR #2:
https://github.com/SalatTime/ai-council/pull/2

## طريقة الاختبار المعتمدة

بعد مراجعة PR #1 ودمجه بموافقة المالك، يجب إعادة توجيه PR #2 إلى `main` ومراجعته من جديد قبل دمجه بموافقة مستقلة.

يحتوي PR #2 على Worker مخصص اسمه `ai-council-staging-migrator` وله D1 binding واحد فقط باسم `STAGING_DB` يشير إلى قاعدة `ai-council-staging`. لا يحتوي GitHub Actions على Cloudflare API token أو صلاحيات نشر Worker؛ بل يستخدم GitHub OIDC برمز قصير العمر ومقيد بالمستودع والفرع والبيئة.

بعد دمج PR #2، يقوم المالك فقط بما يلي:

1. إعادة التأكد من UUID في ملف `wrangler.staging-migrator.example.toml` مقابل قاعدة `ai-council-staging` في لوحة Cloudflare.
2. إنشاء علامة staging مرة واحدة في قاعدة staging فقط، وفق دليل `docs/STAGING_MIGRATOR_SETUP_AR.md`.
3. نشر Worker من جلسة المالك باستخدام إعداد staging المخصص فقط.
4. إعداد GitHub Environment باسم `staging-migrations` مع Required reviewer، وتقييد النشر إلى `main`، ثم إضافة عنوان Worker في متغير `STAGING_MIGRATOR_URL`.
5. تشغيل Workflow يدويًا من `main` بعد المراجعة والموافقة.

يقسم Workflow التنفيذ إلى ثلاث مراحل منفصلة: plan للقراءة فقط يتحقق من OIDC وربط staging ومحتوى migrations دون كتابة، ثم apply، ثم اختبار smoke بعيد. يستخدم كل استدعاء رمز OIDC جديدًا. يسجل apply بصمة SHA-256 لكل migration في نفس دفعة تطبيقها ودفتر Wrangler، ويرفض أي تعديل لاحق في محتوى ملف سبق تطبيقه. حد D1 لاختبار smoke محدد برمجيًا بحد أقصى 47 استعلامًا لكل استدعاء (نحو 46 في المسار الطبيعي)، ويُنفذ التزامن في موجات لا تتجاوز ست عمليات D1 متزامنة.

يشمل اختبار smoke التحقق من ذرية D1 batch عند الفشل، واختبارات الحجوزات المعلقة عبر نافذتين لوحدتي tokens وmicro_neurons، والتسوية الصحيحة والخاطئة، وعمليات hold والتدقيق، والتنظيف مع استرداد بقايا تشغيل سابق.

## ما الذي لم يُثبت بعد؟

نجاح اختبارات Node وSQLite وGitHub Actions لا يثبت سلوك قاعدة D1 البعيدة. الاختبار الحقيقي سيبقى غير منفذ حتى ينشر المالك Worker ويشغّل Workflow يدويًا بعد الموافقات. لا يُسمح بتجاوز هذه البوابة أو لمس `ai-council-db` لإكمال الاختبار.

## حدود ثابتة

- الخطة Workers Free فقط؛ لا بطاقة أو ترقية أو شراء أو Auto-Recharge.
- قاعدة الإنتاج لا تُربط بـ Worker staging ولا تُطبق عليها أي migration جديدة.
- لا D1 Write token ولا Cloudflare API token في GitHub أو ChatGPT.
- جميع بيانات smoke اصطناعية وبمعرّفات فريدة، ولا يوجد استدعاء لمزود نموذج.
- أي غموض في الربط أو حالة الفوترة يؤدي إلى التوقف، لا إلى fallback أو توسيع الصلاحيات.
