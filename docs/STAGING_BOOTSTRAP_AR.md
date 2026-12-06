# إعداد Workers وStaging دون تكرار أخطاء التهيئة

هذا المسار يفصل بين أربعة أشياء كانت تختلط سابقًا: نشر عامل الترحيلات، تهيئة علامة staging على قاعدة فارغة، تطبيق مخطط D1 على staging، ونشر عامل API.

## البنية الثابتة

- `ai-council-staging-migrator`: عامل مستقل، D1 binding واحد اسمه `STAGING_DB`، ومربوط حصريًا بقاعدة `ai-council-staging`.
- `ai-council-staging`: عامل التطبيق، D1 binding اسمه `DB`، وWorkers AI binding اسمه `AI`.
- قاعدة الإنتاج `ai-council-db` ليست ضمن أي ملف إعداد staging أو workflow نشر staging.

## المتطلبات المحمية مرة واحدة

أنشئ GitHub Environment باسم `staging-worker-deploy`، واجعله محميًا بمراجع بشري قبل النشر. أضف إليه:

1. Secret باسم `CLOUDFLARE_API_TOKEN` بصلاحية Workers Scripts Write، وD1 Read اللازمة لقراءة تعريف binding فقط. لا تمنح D1 Write أو Account Admin.
2. Secret اختياري باسم `GROQ_API_KEY`. عند وجوده، يمرره workflow مباشرة إلى Cloudflare Worker Secret ولا يطبعه أو يخزنه في Git أو D1.
3. Variables: `OIDC_ISSUER`, `OIDC_AUDIENCE`, `OIDC_JWKS_URL`, `OIDC_ALLOWED_SUBJECTS`, `OIDC_ALLOWED_CLIENT_IDS`.
4. بعد التحقق يدويًا من أن الحساب على Workers Free، وأن مسار الدفع/الزيادة التلقائية غير مفعّل، أضف المتغير `STAGING_BILLING_NO_PAID_PATH_ACK` بالقيمة الدقيقة `verified-workers-free-no-paid-path-v1`.

أنشئ أيضًا GitHub Environment باسم `staging-migrations` مع Required reviewers وقصر النشر على `main`. أضف داخلها المتغير `STAGING_ENVIRONMENT_GATE_ACK` بالقيمة الحرفية `reviewers-main-only-3-phase-approval-v1`. تبقى هذه القيمة نفسها، وتنطبق أيضًا على مرحلة bootstrap الإضافية.

لا تضف أي API key إلى Git أو ملفات TOML. مفاتيح المزودين - إن لزموا - تبقى Worker Secrets فقط.

## مسار bootstrap لأول تشغيل

قبل هذا التغيير كان أول تشغيل مستحيلًا: كل مسارات plan/apply/smoke تشترط جدول `__ai_council_staging_guard` وعلامته الدقيقة، ولم يكن أي كود أو workflow ينشئهما على قاعدة جديدة.

- نقطة النهاية الوحيدة هي `POST /v1/bootstrap`، ولا تقبل إلا الجسم `{"action":"bootstrap"}`. لا توجد نقطة نهاية غير موثقة.
- تستخدم نفس مدقق GitHub Actions OIDC الموجود: نفس issuer وaudience، ونفس repository وrepository IDs، ونفس `refs/heads/main`، ونفس `workflow_ref` لملف `.github/workflows/staging-migrate.yml`، ونفس بيئة `staging-migrations`، ونفس فحص `jti` والحداثة والتوقيع. أي رمز آخر يُرفض قبل لمس D1.
- لا تكتب إلا إذا كانت قاعدة D1 خالية تمامًا: لا جداول مستخدم، ولا جداول مشروع أو تحكم، ولا views أو triggers أو indexes. جداول D1/SQLite الداخلية `sqlite_*` و`_cf_*` (مثل `_cf_KV`) لا تُحتسب.
- تنشئ جدول `__ai_council_staging_guard` وتدرج القيمة `ai-council-staging-only-v1-7e9bc3f0-7e8d-4a8f-b5d2-55a4a4b9e31c` داخل `db.batch()` واحدة، أي معاملة واحدة: تظهر العلامة كاملة أو لا تظهر.
- إذا كانت العلامة الصحيحة موجودة مسبقًا ولم يوجد أي كائن آخر، تعيد النجاح دون أي كتابة. إعادة التشغيل idempotent.
- إذا وُجدت علامة خاطئة، أو جدول guard بلا صف، أو أي كائن آخر في القاعدة، تفشل بـ 409 دون كتابة. لا تُصلح علامة خاطئة ولا قاعدة غير فارغة.
- إذا تسابقت محاولتا bootstrap، لا تُعلن النجاح إلا بعد قراءة العلامة النهائية والتحقق من القيمة الدقيقة ومن عدم وجود كائنات إضافية. نجاح `db.batch()` وحده ليس دليلًا.
- تستهلك bootstrap قراءة محدودة ثم batch واحدة ثم قراءة تحقق نهائية، أي نحو 4 استعلامات D1 كحد أقصى، أقل بكثير من حد D1 Free البالغ 50 استعلامًا لكل استدعاء Worker. استدعاء `db.batch()` يُحتسب استعلامًا واحدًا لا بعدد عباراته.
- تظل مسارات plan وapply وsmoke العادية تشترط `verifyStagingBinding` والعلامة الدقيقة. لا تستخدم bootstrap لتجاوزها أو إصلاحها.

## ترتيب التشغيل

1. من GitHub Actions شغّل `Deploy isolated staging Workers` على `main` واختر `migrator`. ينشر هذا ملف `wrangler.staging-migrator.toml`. خطوة التشخيص بعده read-only: تقبل إما 200 مع العلامة الدقيقة على قاعدة مهيأة، أو 503 مع `databaseBound=true` و`stagingGuardVerified=false` و`stagingDatabasePristine=true` على قاعدة أول تشغيل فارغة. لا تكتب هذه الخطوة إلى D1 إطلاقًا.
2. شغّل `Staging D1 migrations and remote safety checks` على `main`. الترتيب الإلزامي هو bootstrap ثم plan ثم apply ثم smoke، وكل مرحلة وظيفة مستقلة تحتاج موافقة بشرية منفصلة عبر بيئة `staging-migrations` المحمية، وتعمل فقط على `main` عبر `workflow_dispatch`، وتملك `id-token: write`. اعتمد bootstrap مرة واحدة فقط بعد تأكيد أن القاعدة فارغة، ثم راجع نتيجة plan قبل اعتماد apply، ولا تعتمد smoke قبل نجاح apply.
3. شغّل `Deploy isolated staging Workers` مرة ثانية واختر `runtime`. يرفض هذا المسار النشر ما لم تكن أحدث دورة bootstrap/plan/apply/smoke ناجحة على نفس commit، ويتحقق من صحة علامة staging، ثم ينشر عامل API ويفحص تشخيص `/health`.

## التشخيص

- `GET /health` على migrator يعيد 200 فقط إذا كان D1 binding موجودًا وعلامة staging مطابقة. وإلا يعيد 503 مع حقول تشخيصية غير حساسة. القاعدة الفارغة أول تشغيل تعيد 503 مع `databaseBound=true` و`stagingGuardVerified=false` و`stagingDatabasePristine=true`، وهذا متوقع وآمن قبل bootstrap.
- `GET /health` على API Worker يعرض وجود D1 وWorkers AI وOIDC وصحة مخطط `auth_mode`، ولا يستدعي أي نموذج. يعيد 200 فقط عندما تكون التهيئة الأساسية مكتملة.
- `/v1/respond` لا يرسل طلبًا إلا إذا وجد provider نشطًا، وموافقة بشرية، وحصة حديثة، وحالة دفع آمنة. لا يوجد fallback مدفوع.
- إذا لم يكن Cloudflare Free/no-paid-path مثبتًا، اترك متغير الإقرار غير مضبوط ولا تشغّل workflow. لا يُستنتج وضع الفوترة من وجود رصيد مجاني في الوثائق.

## إصلاحات تمنع تكرار العطل

- أصبح ملف migrator قابلًا للنشر باسم ثابت بدل الاكتفاء بملف `.example.toml`.
- أصبح نشر العاملين منفصلًا وواضح الترتيب.
- أُضيف bootstrap موثق ومسيطر عليه لكسر قفل أول تشغيل، دون فتح كتابة غير موثقة أو إصلاح تلقائي.
- لم يعد نشر migrator يشترط العلامة فورًا بعد أول نشر؛ يقبل تشخيص 503 الآمن لقاعدة فارغة.
- فحص runtime deployment يفرض نجاح أحدث migration + smoke لنفس commit.
- فحص المخطط يتحقق الآن من عمود `provider_models.auth_mode` وtriggerَي الحماية في migration 0010.
- اختبار migration chain كان يتوقف عند 0009 رغم وجود migration 0010؛ أُضيفت 0010 إلى الاختبار.



## استثناء البحث الطارئ (Groq + Exa)

- يستخدم المجلس نموذج `openai/gpt-oss-20b` لأدوار التحليل والنقد والبدائل والإجابة، ويستخدم أداة Groq المدمجة `browser_search` لدور البحث؛ Groq يذكر أن أداة البحث تعمل عبر Exa.
- استثناء الخصوصية يخص استعلامًا عامًا قصيرًا فقط (`PUBLIC_SEARCH_QUERY`، حد 512 حرفًا). سياسة Exa المباشرة تسمح باستخدام الاستعلام للتحسين/التدريب، لكنها تستثني بيانات العملاء التي تعالجها كمعالج أعمال؛ شروط Exa الخاصة بتكامل Groq غير منشورة/غير متحققة. لذلك نعامل الإفصاح واحتمال الاحتفاظ/الاستخدام كاستثناء طارئ محدود.
- لا يرسل النظام نص المحادثة الكامل، ولا كلمات مرور أو مفاتيح API أو بيانات شخصية أو صحية أو مالية خاصة أو معلومات داخلية/سرية أو كود المشروع.
- أُضيف فحص آلي لأنماط الأسرار والبريد وبعض مؤشرات البيانات الخاصة، لكنه ليس بديلًا عن عدم إدخال بيانات خاصة في خانة البحث.
- سجل المزوّد يبقى `BILLING_RISK`، والعامل يبقى معطلًا لهذا المزود حتى تثبت حصة الحساب المجانية، وعدم وجود بطاقة أو مسار مدفوع، وتفعيل Groq ZDR، وحدود أداة البحث، ثم موافقة التفعيل. لا توجد حصة أو quota window مزروعة تلقائيًا.
