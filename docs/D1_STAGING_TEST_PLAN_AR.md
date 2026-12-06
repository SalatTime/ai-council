# خطة اختبار D1 staging المعزول — تحديث 6 ديسمبر 2026

## الحالة الفعلية

- قاعدة D1 باسم `ai-council-staging` موجودة، ومعرّفها الذي تم التحقق منه قراءةً هو `d707fc82-baf8-4be4-85ae-69d403043ef8`.
- قاعدة الإنتاج `ai-council-db` موجودة في الحساب نفسه. لا تُستخدم في هذا الاختبار.
- قاعدة staging ما زالت فارغة: لم تُنشأ علامة الحماية، ولم تُطبق migrations، ولم يُنشر Worker، ولم تُنفذ اختبارات D1 البعيدة.
- حساب Cloudflare يعرض Workers Free نشطة ولا توجد وسيلة دفع مسجلة. حالة الاستخدام المتبقي وحدود الحساب لم تُقرأ بالكامل؛ أي تجاوز أو غموض يجب أن يفشل مغلقًا.
- لا يوجد مزود نشط أو استدعاء API نموذج.

## قرار الأمان: إلغاء مسار D1 API Token

الخطة القديمة كانت تطلب Cloudflare API Token بصلاحية D1 Write لتشغيل `scripts/run-d1-staging-concurrency.js`. هذا المسار غير معتمد لهذا الحساب لأن قاعدة الإنتاج موجودة في الحساب نفسه ولم نثبت إمكانية حصر صلاحية الكتابة بقاعدة staging وحدها.

- لا تنشئ Cloudflare API Token بصلاحية D1 Write.
- لا تشغّل `scripts/run-d1-staging-concurrency.js` على هذا الحساب.
- لا تمنح ChatGPT أو GitHub صلاحية D1 Write أو Workers Editor/Admin.
- لا تستخدم Wrangler أو REST API لتطبيق migrations على قاعدة الإنتاج.

## طريقة الاختبار المعتمدة

PR #2 يستهدف `main` مباشرة، وتم تحديث فرعه إلى أحدث main. يحتوي التغيير على Worker معزول ومستقل `ai-council-staging-migrator` مع D1 binding واحد فقط باسم `STAGING_DB` يشير إلى staging. لا يملك GitHub Actions صلاحية نشر Worker أو Cloudflare API token؛ يستخدم GitHub OIDC قصير العمر ومقيّدًا بهوية المستودع والفرع والـ workflow والبيئة.

بعد مراجعة ودمج كود PR #2، يقوم المالك فقط بالخطوات التالية:

1. إعادة التحقق من UUID في ملف `wrangler.staging-migrator.example.toml` مقابل قاعدة `ai-council-staging`.
2. لا تُنشئ علامة الحماية يدويًا في D1 Console. ستُنشأ عبر مرحلة `bootstrap` الموثقة بعد نشر Worker وإعداد بوابة البيئة (الخطوتان 3 و5). لا تنفذ أي SQL على قاعدة الإنتاج.
3. نشر Worker من جلسة Cloudflare الخاصة بالمالك باستخدام ملف إعداد staging فقط. إذا طلبت Cloudflare بطاقة أو ترقية أو خطة مدفوعة، توقف.
4. التحقق أن Wrangler يعرض العنوان المثبّت حرفيًا `https://ai-council-staging-migrator.scriblith.workers.dev`. لا تستخدم متغير URL ولا wildcard.
5. إنشاء GitHub Environment باسم `staging-migrations`، وضبط Required reviewers وقصر النشر على `main`، ثم إضافة Environment variable بالقيمة الحرفية `STAGING_ENVIRONMENT_GATE_ACK=reviewers-main-only-3-phase-approval-v1`. لا يكفي وجود المتغير وحده بدل قواعد الحماية.
6. تشغيل Workflow يدويًا من `main`. لا يبدأ أي اتصال OIDC قبل اجتياز بوابة البيئة ومتغير التأكيد.

يقسم Workflow التنفيذ إلى أربع وظائف منفصلة ومتسلسلة:
- `bootstrap`: يتحقق من OIDC أولًا، ولا يكتب إلا إذا كانت القاعدة فارغة تمامًا (مع تجاهل جداول `sqlite_*` و`_cf_*` الداخلية)، وينشئ `__ai_council_staging_guard` وعلامتها الدقيقة داخل D1 batch واحدة. إعادة التشغيل على علامة صحيحة لا تكتب شيئًا، والعلامة الخاطئة أو القاعدة غير الفارغة تفشل بـ 409 دون كتابة.
- `plan`: قراءة فقط، يتحقق من OIDC وربط staging وتسلسل migrations وصياغة SQL وبصمات المحتوى، دون أي كتابة.
- `apply`: يطبق migrations بعد موافقة مستقلة، ويسجل migration ودفتر Wrangler وبصمة SHA-256 في D1 batch واحدة.
- `smoke`: اختبار D1 بعيد بعد موافقة مستقلة أخرى، ويتضمن rollback حقيقيًا، واختبارات الحجوزات والتسوية وhold والتنظيف.

كل مرحلة تحصل على OIDC token جديد. لا تبدأ `plan` إلا بعد نجاح وموافقة `bootstrap`، ولا تبدأ `apply` إلا بعد نجاح وموافقة `plan`، ولا يبدأ `smoke` إلا بعد نجاح وموافقة `apply`. لا توجد إعادة محاولات تلقائية أو fallback مدفوع.

حد D1 لطلبات Worker هو 50 استعلامًا في Workers Free؛ ويملك مسار smoke ميزانية برمجية قدرها 47 استدعاء D1، مع احتساب batch كاستدعاء واحد وفق حدود Cloudflare. كما يلتزم الاختبار بحد ستة اتصالات D1 متزامنة لكل استدعاء.

## ما الذي لم يُثبت بعد؟

نجاح Node وSQLite وGitHub Actions لا يثبت سلوك D1 البعيدة. لن نعلن نجاح الاختبار الحقيقي حتى ينشر المالك Worker ويشغّل Workflow بعد إعداد الحماية والموافقات. لا يُسمح بتجاوز هذه البوابة أو لمس `ai-council-db`.

## Workers AI — تجهيز دون تفعيل

- أُضيفت طبقة adapter لـ `@cf/zai-org/glm-4.7-flash` عبر native `AI` binding في Worker staging فقط؛ لا API key ولا Cloudflare API token.
- الموديل مثبت في allowlist، ويرفض adapter أي model id آخر، ويستخدم `rejectIfBusy` حتى لا ينتظر طابور السعة.
- أُضيفت migration `0010_provider_auth_mode.sql` مع `api_key` كقيمة افتراضية لكل المزودين الحاليين، و`cloudflare_ai_binding` حصريًا مع adapter الخاص بـ Cloudflare.
- ما زال `providers` فارغًا، وCloudflare Workers AI في `discoveryQueue` بحالة `BILLING_RISK`. لا يوجد provider row نشط، ولا استدعاء نموذج. لا تفعّل قبل التحقق من رصيد Neurons المتبقي في Dashboard، وتأكيد إعدادات عدم الدفع/إعادة الشحن، والموافقة البشرية.
- حد الخطة المجانية المنشور 10,000 Neurons يوميًا، وطلبات Workers Free تتوقف عند بلوغ الحد بدل تجاوزها إلى الدفع. نستخدم محليًا `micro_neurons` بمعدلات 5,500 لكل input token و36,400 لكل output token للموديل المثبت، مع hold عند غياب usage موثوق.

## حدود ثابتة

- Workers Free فقط؛ لا بطاقة أو ترقية أو شراء أو Auto-Recharge أو paid fallback.
- قاعدة الإنتاج لا تُربط بـ Worker staging ولا تُطبق عليها migrations جديدة.
- لا D1 Write token ولا Cloudflare API token في GitHub أو ChatGPT.
- بيانات smoke اصطناعية فقط، ولا يوجد استدعاء لأي مزود نموذج.
- أي غموض في الربط أو الحصة أو الفوترة يؤدي إلى التوقف الآمن.
