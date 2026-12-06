# إعداد Workers وStaging دون تكرار أخطاء التهيئة

هذا المسار يفصل بين ثلاثة أشياء كانت تختلط سابقًا: نشر عامل الترحيلات، تطبيق مخطط D1 على staging، ونشر عامل API.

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

لا تضف أي API key إلى Git أو ملفات TOML. مفاتيح المزودين - إن لزموا - تبقى Worker Secrets فقط.

## ترتيب التشغيل

1. من GitHub Actions شغّل `Deploy isolated staging Workers` على `main` واختر `migrator`. ينشر هذا ملف `wrangler.staging-migrator.toml` ثم يتحقق من أن عامل الترحيلات يرى علامة staging الصحيحة.
2. شغّل `Staging D1 migrations and remote safety checks` على `main`. وافق على المراحل المحمية منفصلًا: plan ثم apply ثم smoke. لا تنشر عامل API قبل نجاح هذه الدورة.
3. شغّل `Deploy isolated staging Workers` مرة ثانية واختر `runtime`. يرفض هذا المسار النشر ما لم تكن أحدث دورة plan/apply/smoke ناجحة على نفس commit، ويتحقق من صحة علامة staging، ثم ينشر عامل API ويفحص تشخيص `/health`.

## التشخيص

- `GET /health` على migrator يعيد 200 فقط إذا كان D1 binding موجودًا وعلامة staging مطابقة. وإلا يعيد 503 مع حقول تشخيصية غير حساسة.
- `GET /health` على API Worker يعرض وجود D1 وWorkers AI وOIDC وصحة مخطط `auth_mode`، ولا يستدعي أي نموذج. يعيد 200 فقط عندما تكون التهيئة الأساسية مكتملة.
- `/v1/respond` لا يرسل طلبًا إلا إذا وجد provider نشطًا، وموافقة بشرية، وحصة حديثة، وحالة دفع آمنة. لا يوجد fallback مدفوع.
- إذا لم يكن Cloudflare Free/no-paid-path مثبتًا، اترك متغير الإقرار غير مضبوط ولا تشغّل workflow. لا يُستنتج وضع الفوترة من وجود رصيد مجاني في الوثائق.

## إصلاحات تمنع تكرار العطل

- أصبح ملف migrator قابلًا للنشر باسم ثابت بدل الاكتفاء بملف `.example.toml`.
- أصبح نشر العاملين منفصلًا وواضح الترتيب.
- فحص runtime deployment يفرض نجاح أحدث migration + smoke لنفس commit.
- فحص المخطط يتحقق الآن من عمود `provider_models.auth_mode` وtriggerَي الحماية في migration 0010.
- اختبار migration chain كان يتوقف عند 0009 رغم وجود migration 0010؛ أُضيفت 0010 إلى الاختبار.


## استثناء البحث الطارئ (Groq + Exa)

- يستخدم المجلس نموذج `openai/gpt-oss-20b` لأدوار التحليل والنقد والبدائل والإجابة، ويستخدم أداة Groq المدمجة `browser_search` لدور البحث؛ Groq يذكر أن أداة البحث تعمل عبر Exa.
- استثناء الخصوصية يخص استعلامًا عامًا قصيرًا فقط (`PUBLIC_SEARCH_QUERY`، حد 512 حرفًا). سياسة Exa المباشرة تسمح باستخدام الاستعلام للتحسين/التدريب، لكنها تستثني بيانات العملاء التي تعالجها كمعالج أعمال؛ شروط Exa الخاصة بتكامل Groq غير منشورة/غير متحققة. لذلك نعامل الإفصاح واحتمال الاحتفاظ/الاستخدام كاستثناء طارئ محدود.
- لا يرسل النظام نص المحادثة الكامل، ولا كلمات مرور أو مفاتيح API أو بيانات شخصية أو صحية أو مالية خاصة أو معلومات داخلية/سرية أو كود المشروع.
- أُضيف فحص آلي لأنماط الأسرار والبريد وبعض مؤشرات البيانات الخاصة، لكنه ليس بديلًا عن عدم إدخال بيانات خاصة في خانة البحث.
- سجل المزوّد يبقى `BILLING_RISK`، والعامل يبقى معطلًا لهذا المزود حتى تثبت حصة الحساب المجانية، وعدم وجود بطاقة أو مسار مدفوع، وتفعيل Groq ZDR، وحدود أداة البحث، ثم موافقة التفعيل. لا توجد حصة أو quota window مزروعة تلقائيًا.
