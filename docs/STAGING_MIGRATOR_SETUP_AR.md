# بوابة ترحيلات D1 staging عبر GitHub OIDC

هذه البوابة مخصصة لقاعدة **ai-council-staging** فقط. لا تستخدم Cloudflare API Token، ولا تمنح GitHub أو ChatGPT صلاحية D1 Write أو Workers Editor.

## التصميم والحدود

- Worker مستقل اسمه **ai-council-staging-migrator**، وله D1 binding واحد باسم **STAGING_DB**.
- إعداد النشر **wrangler.staging-migrator.example.toml** يحتوي اسم staging ومعرّفها فقط.
- Worker لا يخزن Cloudflare API Token أو أي مفتاح حساب.
- GitHub Actions يطلب JWT قصير العمر لجمهور ثابت، ثم يرسله إلى Worker.
- لأن هذا المستودع أُنشئ بعد 15 يوليو 2026، يستخدم GitHub subject claim غير قابل لإعادة التخصيص؛ القيمة المثبتة في Worker هي `repo:SalatTime@319993432/ai-council@1483886451:environment:staging-migrations`. لا تستبدلها بصيغة الأسماء القديمة.
- Worker يتحقق من توقيع RS256 عبر مفاتيح GitHub، ثم يقيّد الطلب إلى المستودع ومعرّفه، ومالك المستودع ومعرّفه، وحدث workflow_dispatch، وفرع main، وبيئة staging-migrations، وملف Workflow المحدد، وcommit SHA.
- نقطة النهاية لا تقبل SQL من الطلب. تقرأ فقط ملفات migrations المرقمة من commit الذي يحمله رمز GitHub الموثق.
- كل migration واسمها في `d1_migrations` وبصمة SHA-256 الخاصة بها في `staging_migration_hashes` تُكتب داخل D1Database.batch() واحدة. إذا تغير محتوى ملف سبق تطبيقه، يرفض Worker التشغيل بدل تخطيه بصمت. توثيق Cloudflare يذكر أن batch تنفذ داخل معاملة SQLite واحدة، وتُرجع كل التغييرات أو تتراجع عنها كلها.
- يبدأ Workflow بمرحلة `bootstrap` محمية على قاعدة فارغة، ثم `plan` للقراءة فقط، ثم `apply` في استدعاء مستقل، ثم `smoke` في استدعاء رابع، مع رمز OIDC جديد لكل مرحلة. `plan` يتحقق من JWT وربط staging، يجلب migrations من commit المثبت، ويفحص SQL وبصمات الملفات الموجودة دون أي كتابة.
- اختبار smoke يستهلك نحو 46 استعلام D1 في المسار الطبيعي، ويملك حدًا برمجيًا صارمًا قدره 47 استعلام D1 لكل استدعاء. حد D1 Free هو 50 استعلامًا لكل استدعاء Worker، واستدعاء `db.batch()` يُحتسب استعلامًا واحدًا لا بعدد عباراته. هذا منفصل عن حد Workers لطلبات HTTP الفرعية (subrequests).
- اختبار D1 البعيد يشمل اختبار rollback حقيقيًا على D1: ينشئ جدولًا تجريبيًا، ويسجل اسمًا في d1_migrations، ثم يتعمد إخفاق عبارة لاحقة ويتأكد من تراجع الجدول والسجل معًا. ويشمل أيضًا 12 محاولة حجز لكل وحدة (tokens وmicro_neurons)، تُنفذ في موجتين متتاليتين من 6 اتصالات كحد أقصى لكل موجة، عبر نافذتين، وفحص قفل الحجز المعلّق، ورفض تسوية Neurons غير المطابقة، والتحقق من hold وسجلات التدقيق. تُنشأ البيانات الاصطناعية وتُنظف في دفعات، كما تُمسح بقايا بادئات الاختبار المعروفة وبقايا اختبار atomicity في بداية التشغيل التالي.
- مرحلتا `apply` و`smoke` تستهلكان `jti` مرة واحدة قبل أي تعديل على بيانات التطبيق أو تشغيل الاختبار، ويُرفض الرمز المكرر بـ 409. مرحلتا `bootstrap` و`plan` للقراءة/التهيئة ولا تحتاجان إلى تخزين `jti`. كما يرفض Worker إعادة تشغيل محاولة GitHub قديمة (`run_attempt` أكبر من 1)، ويمنع قفل D1 تشغيل عمليتين بالتزامن.
- لا يطبق Worker أي migration على قاعدة أخرى من خلال هذا التصميم، لأن ربطه الوحيد هو staging. لا تمنح أي مستخدم أو نظام آلي صلاحية تعديل أو إعادة نشر هذا Worker.

## تهيئة علامة staging عبر bootstrap

لم يعد مطلوبًا تنفيذ SQL يدويًا في D1 Console. نقطة النهاية `POST /v1/bootstrap` موجودة خصيصًا لكسر قفل أول تشغيل، وتعمل فقط بعد التحقق الكامل من GitHub Actions OIDC.

- تقبل فقط الجسم `{"action":"bootstrap"}` من workflow `.github/workflows/staging-migrate.yml` ضمن بيئة `staging-migrations` وفرع `main`.
- ترفض أي قاعدة غير فارغة: لا جداول مستخدم، ولا جداول مشروع أو تحكم، ولا views أو triggers أو indexes. جداول `sqlite_*` و`_cf_*` الداخلية لا تُحتسب.
- تنشئ `__ai_council_staging_guard` وتدرج القيمة الدقيقة `ai-council-staging-only-v1-7e9bc3f0-7e8d-4a8f-b5d2-55a4a4b9e31c` داخل `db.batch()` واحدة، ثم تقرأ العلامة النهائية للتحقق.
- إعادة التشغيل على قاعدة تحمل العلامة الصحيحة آمنة ولا تكتب شيئًا. العلامة الخاطئة أو القاعدة غير الفارغة تفشل بـ 409 دون أي كتابة أو إصلاح تلقائي.
- استخدم مرحلة bootstrap مرة واحدة فقط قبل plan. لا تستخدمها على قاعدة تحتوي بيانات أو جداول مشروع.

Worker يقرأ العلامة قبل أول كتابة في plan/apply/smoke، ويتوقف أيضًا إذا وجد جداول المشروع في قاعدة لا تحتوي سجل d1_migrations المتوقع.

## نشر Worker مرة واحدة من جلسة المالك

بعد مراجعة ودمج الكود إلى الفرع main:

0. تم التحقق عبر Cloudflare read-only API في 5 ديسمبر 2026 أن نطاق الحساب **scriblith.workers.dev** أصبح موجودًا. لا تحتاج إلى إنشاء نطاق إضافي. هذا التحقق لم ينشر Worker ولم يكتب إلى D1. إذا ظهرت مطالبة ببطاقة أو ترقية أو تمكين خطة مدفوعة، توقف ولا توافق.
1. سجّل الدخول على جهازك باستخدام جلسة Cloudflare المملوكة لك:

   ~~~sh
   npx wrangler login
   ~~~

2. من مجلد المستودع، انشر باستخدام ملف staging المخصص فقط:

   ~~~sh
   npx wrangler deploy --config wrangler.staging-migrator.example.toml
   ~~~

3. العنوان الكامل المثبّت مسبقًا في Workflow وملف الاستدعاء هو `https://ai-council-staging-migrator.scriblith.workers.dev`، اعتمادًا على اسم Worker ونطاق الحساب المؤكد. بعد النشر، تحقق أن Wrangler يعرض هذا العنوان حرفيًا. إذا اختلف، توقف ولا تشغّل Workflow ولا ترسل OIDC token؛ يجب تحديث التثبيت واختبارات CI أولًا.
4. لا تعدّل شرط المضيف إلى نمط عام، ولا تستخدم repository/environment variable لهذا العنوان. يرفض ملف الاستدعاء أي URL مختلف عن المضيف المثبّت حرفيًا.

النشر الأول يتطلب إجراءً من مالك الحساب لأن إنشاء Worker يحتاج صلاحية Workers Admin. لا تمنح GitHub أو ChatGPT أي صلاحية Cloudflare إضافية بعده. احتفظ بإدارة Worker في جلسة المالك فقط؛ امتلاك Editor أو Admin عليه يسمح بتغيير إعداداته وربطه.

## إعداد GitHub مرة واحدة

1. من المستودع افتح **Settings → Environments** وأنشئ بيئة باسم **staging-migrations**.
2. أضف المراجع/المراجعين المناسبين ضمن **Required reviewers**، وقيّد النشر إلى main فقط. لا تفعّل **Prevent self-review** إلا إذا كان هناك مراجع آخر غير الشخص الذي بدأ التشغيل؛ تفعيله مع مالك وحيد قد يمنع المالك من اعتماد الوظائف.
3. من **Environment variables** داخل البيئة نفسها (وليس Repository variables) أضف المتغير `STAGING_ENVIRONMENT_GATE_ACK` بالقيمة الحرفية `reviewers-main-only-3-phase-approval-v1`. لا تضفه إلا بعد التأكد من حفظ Required reviewers وقصر النشر على main. هذا متغير تأكيد إضافي؛ لا يحل محل حماية المراجعين.
4. لا حاجة إلى إنشاء متغير GitHub باسم **STAGING_MIGRATOR_URL**؛ العنوان مثبت حرفيًا داخل Workflow، وملف الاستدعاء يتحقق من مطابقته قبل طلب OIDC.
5. لا تنشئ أي Cloudflare API Token ولا تضف أي سر Cloudflare إلى GitHub.

**تنبيه أمان:** إذا أشارت وظيفة إلى Environment غير موجودة، فقد ينشئها GitHub تلقائيًا بلا قواعد حماية أو أسرار. لذلك لا تشغّل Workflow قبل إنشاء `staging-migrations` وضبط المراجعين وفروع النشر والمتغير أعلاه. ملف الاستدعاء يوقف التنفيذ قبل طلب OIDC إذا لم يجد متغير التأكيد.

بعد دمج PR #2 ومراجعة إعداد البيئة، شغّل **Staging D1 migrations and remote safety checks** يدويًا من تبويب Actions واختر main. ينفذ Workflow التحقق المحلي أولًا، ثم أربع وظائف متسلسلة منفصلة: `bootstrap` لعلامة staging على قاعدة فارغة، ثم `plan` للقراءة فقط، ثم `apply`، ثم `smoke`. كل وظيفة تشير إلى Environment المحمية نفسها `staging-migrations`، ولذلك تتطلب موافقة مستقلة قبل بدء الوظيفة التالية. لا توافق على `bootstrap` إلا بعد تأكيد أن القاعدة فارغة، ولا توافق على `apply` إلا بعد مراجعة نتيجة `plan`، ولا توافق على `smoke` إلا بعد التأكد من نجاح `apply`. كل مرحلة تحصل على OIDC token جديد. لا يوجد تشغيل تلقائي عند push أو عند فتح Pull Request.

## السلوك عند الفشل أو إعادة التشغيل

- رمز غير صالح أو Claims غير متطابقة: 401، دون لمس D1.
- علامة staging غير موجودة أو قاعدة غير متوقعة: 412، دون أي كتابة.
- ترحيل غير متسلسل أو SQL غير مسموح أو مجهول أو بصمة محتوى لا تطابق ملفًا سبق تطبيقه: تتوقف المهمة.
- مرحلة `plan` لا تُنشئ جداول ولا تستهلك سجلات التشغيل ولا تكتب أي بيانات؛ فشلها يمنع مرحلتي `apply` و`smoke`.
- مرحلة `bootstrap` تفشل بـ 409 دون كتابة إذا وجدت قاعدة غير فارغة أو علامة خاطئة، وتنجح دون كتابة إذا كانت العلامة الصحيحة موجودة مسبقًا.
- فشل batch: تتراجع أوامر migration وسجل اسمها معًا.
- رمز OIDC مكرر أو تشغيل متزامن: يُرفض؛ لا تُعاد المحاولة تلقائيًا.
- إعادة تشغيل GitHub لنفس المحاولة القديمة مرفوضة. إذا انقطع الاتصال أو فشلت مرحلة، ابدأ **تشغيلًا يدويًا جديدًا** من main؛ سيُصدر GitHub رموزًا جديدة، وسيتخطى Worker أسماء migrations المسجلة بالفعل قبل إعادة مرحلة smoke.
- لا يُرسل Worker تفاصيل SQL أو بيانات قاعدة البيانات في استجابة الخطأ.

## ما الذي لا يفعله هذا التغيير؟

- لا ينشر Worker تلقائيًا ولا يضيف D1 binding إلى حسابك.
- لا يشغّل migrations الآن.
- لا يكتب أو يقرأ بيانات قاعدة الإنتاج.
- لا يشغّل مزودي نماذج ولا ينشئ مفاتيح API ولا يفعّل فوترة.
- لا يمنح GitHub أو ChatGPT صلاحيات نشر Worker.
- لا يثبت نجاح D1 البعيدة حتى يوافق المالك على النشر الأول، ويُعد GitHub Environment، ثم يشغّل Workflow يدويًا.

## المصادر الفنية

- D1 Worker API: https://developers.cloudflare.com/d1/worker-api/d1-database/
- D1 migrations وd1_migrations ledger: https://developers.cloudflare.com/d1/reference/migrations/
- GitHub OIDC reference and claims: https://docs.github.com/en/actions/reference/security/oidc

## الحالة الحالية بعد تحديث 6 ديسمبر 2026

- دُمج PR #1 في `main` عند commit `5523ebafde288935d57592de3f5d41e9410f6848`. PR #2 يستهدف `main` بالفعل، وما زال Draft وغير مدمج.
- نطاق الحساب `scriblith.workers.dev` تم التحقق منه عبر Cloudflare read-only API.
- لم تُنشأ علامة الحماية بعد في قاعدة `ai-council-staging`. أصبح إنشاؤها يتم عبر مرحلة `bootstrap` الموثقة والمسيطر عليها، وليس عبر SQL يدوي، بعد التحقق من أن القاعدة فارغة تمامًا.
- ثُبّت عنوان Worker المتوقع حرفيًا في Workflow وملف الاستدعاء: `https://ai-council-staging-migrator.scriblith.workers.dev`. لا يزال Worker غير منشور، لذلك يجب على المالك التحقق من تطابق عنوان Wrangler حرفيًا عند النشر.
- أُعيد تصميم Workflow إلى وظائف مستقلة متسلسلة `bootstrap` ثم `plan` ثم `apply` ثم `smoke`، وتخضع كل وظيفة لموافقة منفصلة عبر GitHub Environment نفسها. ويوقف ملف الاستدعاء التنفيذ قبل طلب OIDC إذا غاب متغير التأكيد `STAGING_ENVIRONMENT_GATE_ACK` من Environment.
- نشر migrator أصبح يستخدم تشخيصًا read-only يقبل 503 مع `databaseBound=true` و`stagingGuardVerified=false` و`stagingDatabasePristine=true` على قاعدة أول تشغيل فارغة، ولا يكتب إلى D1.
- لم يُنشر Worker، ولم تُطبق migrations، ولم يُنفذ اختبار D1 بعيد. قاعدة الإنتاج `ai-council-db` لم تُمس. لا D1 Write token ولا مفاتيح Cloudflare ولا فوترة أو مزودات مدفوعة.
- لا تدمج PR #2 ولا تنشر Worker ولا توافق على مراحل الكتابة/الاختبار حتى تكتمل مراجعة PR #2 وتُهيأ حماية Environment.



- تأكد حساب Cloudflare من خطة Workers Free النشطة وعدم وجود وسيلة دفع مسجلة. هذا لا يثبت وحده حالة كل حدود الاستهلاك، لذا لا نشر أو تشغيل يتجاوز الحصة المجانية.
- قاعدة `ai-council-staging` موجودة لكنها لا تزال فارغة؛ لم تُنشأ علامة الحماية أو تطبق migrations. Worker غير منشور، وGitHub Environment لم يتم التحقق من إعداد Required reviewers وmain-only بعد.
