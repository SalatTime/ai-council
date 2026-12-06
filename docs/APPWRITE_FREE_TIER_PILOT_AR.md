# تجربة بديل استضافة مجاني دائمًا: Appwrite Cloud Free

> الحالة: **خطة تجريبية معزولة، غير مفعّلة، ولا تستبدل Cloudflare تلقائيًا.**
> لا توجد بيانات حقيقية أو أسرار أو مزوّد نماذج حي في هذه التجربة.

## لماذا Appwrite؟

Appwrite Cloud يوفّر في الخطة المجانية مجموعة متكاملة أقرب إلى احتياجات AI Council من استضافة واجهة ثابتة فقط:

- Appwrite Sites لاستضافة الواجهة.
- Functions لتشغيل API ومنفّذ المهام.
- TablesDB لبيانات الحسابات والمهام والحصص.
- Auth أو OIDC الحالي للمصادقة.
- Realtime لإرسال تحديثات المهمة إلى المتصفح.

المصادر الرسمية:
- الأسعار والحدود: https://appwrite.io/pricing
- سياسة الخطة المجانية: https://appwrite.io/docs/advanced/billing/free
- الوظائف: https://appwrite.io/docs/products/functions/functions
- بثّ الاستجابة: https://appwrite.io/docs/products/functions/develop
- التنفيذ المتزامن وغير المتزامن: https://appwrite.io/docs/products/functions/execute
- قاعدة البيانات والمعاملات: https://appwrite.io/docs/products/databases/tablesdb/transactions
- Realtime: https://appwrite.io/products/realtime
- Sites: https://appwrite.io/products/sites

## حدود Appwrite Cloud Free التي يجب التعامل معها

حسب صفحة الأسعار الرسمية وقت إعداد هذه المراجعة:

| المورد | حد Free |
|---|---:|
| API bandwidth | 5 GB / شهر |
| Storage | 2 GB |
| Function executions | 750,000 / شهر |
| Monthly active users | 75,000 |
| Databases | قاعدة واحدة لكل مشروع |
| Buckets | حاوية واحدة لكل مشروع |
| Functions | وظيفتان لكل مشروع |
| Sites | غير محدودة |
| Database reads | 500,000 / شهر |
| Database writes | 250,000 / شهر |
| Function compute | 100 GB-hour / شهر |
| Function runtime | 0.5 CPU و512 MB |
| Realtime connections | 250 متزامنًا |
| Realtime messages | 2 مليون / شهر |
| Transaction operations | 100 عملية لكل معاملة |

**قيود تشغيلية مهمة:**

1. المشاريع المجانية تُوقَف بعد أسبوع من عدم النشاط؛ لا نعدّ Appwrite ضمان uptime دائمًا أو بديلًا مدفوعًا.
2. استدعاء Function المتزامن عبر نطاق HTTP محدود بـ60 ثانية. يمكن أن يصل timeout الوظيفة الخلفية إلى 15 دقيقة، لكن التنفيذ غير المتزامن لا يعيد body streaming إلى المتصفح.
3. يمكن بثّ استجابة Function عبر `sendStream()`، لكن تنفيذ HTTP المتزامن عبر نطاق function يتوقف عند 60 ثانية، والـ timeout الافتراضي للوظيفة 15 ثانية ما لم يُضبط داخل الحد المسموح.
4. عند بلوغ حدود الخطة المجانية، تتوقف/تُجمّد إمكانات مثل function executions وRealtime وعمليات الكتابة حسب نوع المورد. لا نرقّي الخطة ولا نشتري موارد إضافية.
5. تسجيل الحساب لا يعني أن شرط عدم طلب بطاقة قد تم التحقق منه. إذا طلب التسجيل بطاقة أو تفعيل فوترة أو خطة مدفوعة، **أوقف الإعداد ولا تكمل**.

## التصميم المقترح

نستخدم Appwrite كتجربة نشر بديلة في مجلد/طبقة مستقلة، مع إبقاء مسار Cloudflare الحالي كما هو حتى اجتياز اختبارات القبول.

### الوظائف

- **Function A — API Gateway:** نقطة دخول واحدة لعمليات الواجهة القصيرة. تتحقق من رمز OIDC على الخادم، وتتحقق من ملكية المهمة، وتنشئ مهمة جديدة، وتقرأ حالتها/نتيجتها، وتقبل طلب الإلغاء. لا تثق أبدًا بمعرّف مستخدم مرسل من العميل وحده.
- **Function B — Council Worker:** وظيفة خلفية غير متزامنة تُشغّل عند إنشاء مهمة في جدول jobs. تقرأ المهمة من قاعدة البيانات، تتحقق من الموافقة البشرية والحصة المجانية وحداثة دليل الفوترة لكل مزوّد، ثم تنفّذ مراحل المجلس وتكتب الحالة والتقدم والنتيجة.
- تُرسل Function A تحديثات قصيرة إلى المتصفح، بينما يستمع المتصفح عبر Appwrite Realtime إلى سجل المهمة المصرّح للمستخدم بقراءته. هذا هو المسار الأساسي للمهام الطويلة؛ لا نعتمد على HTTP stream أطول من 60 ثانية.
- يمكن استخدام `sendStream()` للطلبات القصيرة فقط، مع حدث نهائي صريح وإغلاق العميل بعده.

### تخزين البيانات

- جدول `jobs`: المالك، الحالة، وقت الإنشاء/التحديث، مؤشر الإلغاء، النتيجة، ورمز idempotency.
- جداول `provider_controls` و`provider_models` و`quota_windows` و`reservations` و`provider_locks`: كتالوج خاص وحالة Free-Only والحصص والحجوزات.
- جداول الأحداث/التقدم: لا تخزّن prompt أو أسرارًا أو بيانات شخصية غير لازمة.
- استخدم Appwrite TablesDB transactions والعمليات الذرية مع unique IDs لمنع الحجوزات المكررة وتجاوز الحصص بالتوازي. يجب اختبار التعارضات والتزامن قبل قبول المسار.

### الأمان

- لا يوجد Appwrite API key أو مزوّد key أو سر OIDC داخل ملفات الويب أو Android أو Git.
- تخزّن الأسرار داخل Function secret environment variables فقط.
- تظل المصادقة والتحقق من OIDC والتفويض على الخادم.
- Realtime غير مفعّل في هذه المرحلة. صفوف jobs وجميع الجداول الداخلية بلا صلاحيات مباشرة؛ لا تستخدم `Role.any()` لسجلات المجلس الخاصة.
- الإلغاء يتحقق قبل كل مرحلة وقبل كل dispatch خارجي. لا يمكن الادعاء بإيقاف طلب خارجي جارٍ ما لم يدعم المزود الإلغاء.
- لا يستدعي المسار أي مزوّد حي افتراضيًا. يبقى registry على `UNKNOWN` أو `BILLING_RISK` حتى دليل حديث للحصة والمجانية والفوترة وموافقة بشرية واضحة.
- لا يرسل النظام النص الكامل للمحادثة إلى خدمات استضافة أو ذكاء اصطناعي خارجية لأغراض التطوير أو التحليل.

## بوابة منع الدفع

- لا تضع أي بطاقة، ولا تفعّل أي خطة مدفوعة، ولا تنشئ ميزانية تسمح بعمليات شراء تلقائية.
- لا تستخدم APIs تتجاوز حدود المجانية أو تُحوّل الطلب تلقائيًا إلى الدفع.
- عند عدم معرفة حالة الفوترة أو الحصة: أوقف الاستدعاء.
- عند نفاد quota: أظهر للمستخدم أن الخدمة متوقفة حتى دورة التجديد؛ لا fallback مدفوع.
- لا تنفّذ نشرًا حيًا قبل التحقق من خطة Appwrite Free الفعلية داخل حساب المالك، وعدم اشتراط وسيلة دفع، ووجود بيئة تجريبية منفصلة.

## خطة التنفيذ والقبول

1. أنشئ محول Appwrite جديدًا معزولًا، ولا تعدّل ملفات Cloudflare أو تحذفها.
2. أعد استخدام منطق المصادقة وFree-Only والمزوّدات حيث يمكن، واكتب adapters مستقلة لـTablesDB وFunctions وRealtime.
3. نفّذ migrations من SQLite/D1 schema إلى TablesDB schema مع مراجعة indexes، uniqueness، idempotency، and atomic quota reservations.
4. انقل SSE الطويل إلى queued jobs + Realtime، واختبر reconnect وauthorization وcancel وduplicate delivery وpartial failure.
5. أضف اختبارات محلية باستخدام stubs ومحاكاة Appwrite؛ لا تستخدم حسابًا حقيقيًا أو API keys في CI العام.
6. شغّل lint/typecheck/unit/integration/security/build tests وواجهات Android إذا كانت ذات صلة.
7. انشر فقط إلى مشروع Appwrite Free فارغ مخصص للتجربة، وبعد إثبات عدم وجود رسوم/بطاقة/ترقية. لا تستورد بيانات المستخدمين.
8. اختبر endpoint الصحة وتسجيل الدخول ومهمة Mock فقط، ثم اكتب تقرير مقارنة بالأدلة قبل اتخاذ قرار cutover.

## قرار الانتقال

لا يتم التحويل إلى Appwrite أو إزالة Cloudflare إلا بعد إثبات:
- تشغيل الموقع ومصادقته فعليًا.
- نجاح مهمة مجلس Mock من البداية للنهاية، ثم اختبارات المزودات دون تشغيل حي غير مصرّح به.
- سلامة الحصص والتزامن والإلغاء والعزل بين المستخدمين.
- نجاح حدود Free تحت حمل اختباري واقعي.
- قبول المالك صراحةً لقيود توقف المشروع بعد أسبوع خمول وحدود الحصص.

**القرار الحالي:** Appwrite Cloud Free مرشح عملي للـ pilot، وليس ضمانًا لاستضافة إنتاجية 24/7. يظل Cloudflare محفوظًا كمسار قائم إلى أن ينجح البديل في الاختبارات ويُختار صراحةً.


---

## تنفيذ محول TablesDB الفعلي — مرحلة محلية غير منشورة

أُضيف الآن ملف platform/appwrite-free-pilot/tables-store.js كمحول server-side يستخدم واجهة Appwrite TablesDB الرسمية المحقونة من نقطة تشغيل الخادم. لا يستورد SDK داخل المتصفح، ولا يملك مفاتيح تشغيل افتراضية، ولا ينشئ عميلًا حيًا بنفسه. اختبارات CI تستخدم SDK وهميًا حتميًا ولا تنفذ أي طلب شبكة.

### الجداول المطلوبة

استخدم معرفات الجداول المطابقة لأسماء APPWRITE_PILOT_TABLES في schema.js، أو مرّر معرفات مخصصة إلى المحول. يجب إنشاء الأعمدة والـ indexes وفق الوصف البرمجي هناك:

| الجدول | الغرض | صلاحيات العميل |
|---|---|---|
| jobs | حالة المهمة ونتيجتها وتقدمها | قراءة المالك فقط، مع Row Security |
| idempotency | منع إعادة إنشاء المهمة لنفس المالك/المفتاح | لا شيء |
| quota_windows | نافذة حصة المزوّد وعدّادات الحجز والاستهلاك | لا شيء |
| reservations | سجل الحجز والإرسال والتسوية | لا شيء |
| provider_controls | حالة المجانية والفوترة والأدلة والإيقاف | لا شيء |
| provider_locks | منع أكثر من طلب غير محسوم للمزوّد نفسه | لا شيء |

schema.js وصف مراجعة وإعداد وليس migration ينفّذ نفسه؛ لم يتم إنشاء قاعدة أو جدول في حساب Appwrite.

### الضمانات داخل المحول

- إنشاء المهمة وسجل idempotency داخل معاملة واحدة. يُخزّن hash لمفتاح idempotency بدل المفتاح الخام.
- حجز الطلب والوحدات وإنشاء سجل الحجز وقفل المزوّد داخل معاملة واحدة. تستخدم العدّادات الرقمية min وmax، ويكون معرف الحجز ثابتًا لكل مرحلة حتى لا تتحول إعادة المحاولة إلى حجز جديد.
- قفل دائم حتى التسوية أو المصالحة يمنع طلبًا ثانيًا غير محسوم للمزوّد نفسه، مثل شرط NOT EXISTS في مسار D1 الحالي.
- بوابات عدّادية ذرّية تفصل بين releaseNotSent وmarkDispatchStarted؛ لا يمكن للمسارين استهلاك الإذن نفسه بالتوازي. بعد بدء الإرسال لا تُحرر الحصة؛ الغموض يحوّل الحجز إلى unknown ويوقف المزوّد ويُبقي القفل والحصة حتى المصالحة البشرية.
- التسوية تستخدم الوحدات الفعلية، وتوقف المزوّد عند تجاوز التقدير للحد. لا يتم ادعاء أن الطلب الخارجي يمكن استرجاعه بعد إرساله.
- تحديثات الوظائف تستخدم شرط version في استعلام التحديث، كما أن العامل يعيد قراءة أحدث نسخة قبل وضع الحالة النهائية حتى لا يستبدل طلب إلغاء متزامن بنتيجة مكتملة.
- صلاحيات صف المهمة لا تقبل any أو أدوارًا عامة؛ يلزم resolver خادمي يحوّل OIDC subject الموثّق إلى Appwrite User ID ويرجع صلاحية قراءة لذلك المستخدم وحده.

**حدود ما تم إنجازه:** المحول والعقود والـ fake-SDK tests موجودة على الفرع، لكن لم يتم بعد ربطه بمسار worker/orchestrator الحقيقي، ولم تُنفّذ migrations الفعلية أو إعداد هوية Appwrite/OIDC/Realtime في مشروع حي. يجب أن ينفذ كل مسار إرسال مستقبلي تسلسل reserve ثم markDispatchStarted مباشرة قبل استدعاء المزوّد، ثم settle أو markUnknown. لا تستدعِ المزوّد قبل نجاح علامة الإرسال. جميع جداول النظام الداخلية خاصة، واشتراك Realtime يجب أن يقتصر على جدول jobs وصفوف مالكها.

يعتمد المحول على واجهات createTransaction وcreateRow وupdateRows وincrementRowColumn وdecrementRowColumn وdeleteRow وupdateTransaction. تدعم معاملات TablesDB العمليات المرحلية والتغييرات الذرية مع كشف تعارض الصفوف، والحد المعلن للخطة Free هو 100 عملية للمعاملة الواحدة: https://appwrite.io/docs/products/databases/tablesdb/transactions. وتُضبط صلاحيات الصفوف من جهة الخادم وفق وثائق Appwrite: https://appwrite.io/docs/advanced/security/permissions.

**قرار الاستضافة لم يتغير:** لا ربط بحساب أو قاعدة حية، لا نشر، لا نقل بيانات، لا أسرار، ولا تفعيل مزود. يبقى Cloudflare دون تغيير إلى أن يمر اختبار staging حقيقي وتثبت الخطة المجانية بلا بطاقة أو فوترة ويختار المالك الانتقال.


---

## Functions API وWorker — تنفيذ محلي مع بوابة تعطيل حي

أُضيفت نقطتا دخول Node.js منفصلتان:
- platform/appwrite-free-pilot/api-entrypoint.js — API Function للإنشاء والقراءة والإلغاء.
- platform/appwrite-free-pilot/worker-entrypoint.js — Event-only worker لمهمة جديدة من TablesDB.
- platform/appwrite-free-pilot/function-runtime.js — التحقق من المشغّل، OIDC، اتصال TablesDB، وربط محرك المجلس.

### Function API

يستخدم API Function التحقق الحالي createOidcAuthenticator مع issuer وaudience وJWKS وقوائم subjects وclient IDs. لا يثق في ownerId أو providerId أو modelId أو quotaWindowId المرسلة من المتصفح. يجب إعداد Execute access على Any لاستخدام OIDC الخارجي الخاص بالتطبيق؛ هذا لا يعني قبول المستخدم دون رمز صحيح. يمنح Function dynamic key بأقل scopes اللازمة للجداول المحددة فقط. الصفوف خاصة ولا تُقرأ من المتصفح مباشرة.

متغيرات البيئة المطلوبة تشمل APPWRITE_DATABASE_ID وOIDC_ISSUER وOIDC_AUDIENCE وOIDC_JWKS_URL وOIDC_ALLOWED_SUBJECTS وOIDC_ALLOWED_CLIENT_IDS، ومعرفات الجداول APPWRITE_*_TABLE_ID. تؤخذ مفاتيح Appwrite من headers أو function environment server-side ولا تُسجل.

### Event-only worker

يجب أن يكون Execute access فارغًا تمامًا. أضف Event واحدًا من شكل:
tablesdb.DATABASE_ID.tables.JOBS_TABLE_ID.rows.*.create

يرفض العامل أي تشغيل غير event trigger، ويطابق x-appwrite-event مع database/table/row ID، ويتأكد أن $id في body يطابق الحدث. ثم يقرأ المهمة من قاعدة البيانات ويطالب بها بمعاملة ذرية باستخدام version وworkerClaimId وworkerLeaseUntilMs. تكرار تسليم الحدث لا ينتج معالجة مكررة قبل انتهاء lease.

### الربط مع محرك المجلس

يستدعي العامل محرك createAppwriteCouncilEngine الذي يعيد استخدام createCouncilGateway وcreateCouncilOrchestrator الحاليين، ولا ينشئ مسار dispatch موازيًا. يُنشأ internal authenticator محدود بالعامل وبمالك المهمة المخزّن؛ لا يُحفظ Bearer token الخاص بالمستخدم في الصفوف. يحدّث العامل تقدم المرحلة في المهمة، ويفحص الإلغاء قبل كل طلب مرحلة.

لكن liveDispatchEnabled=false وfreePlanVerified=false ثابتتان داخل هذا الـ pilot، ومستودع المزوّد يعيد صفر مرشحين، وregistry الافتراضي يحتوي disabled adapters فقط. لذلك تصل المهمة إلى محرك المجلس الداخلي، ثم تنتهي blocked برسالة NO_VERIFIED_FREE_PROVIDER قبل أي طلب نموذج. هذا مسار تحقق للربط، وليس تشغيلًا حيًا للنماذج.

**قيود معروفة:** لا توجد هوية Appwrite user مرتبطة بـOIDC subject، لذلك لا direct row permissions ولا Realtime subscriptions؛ كل القراءة تتم عبر API الموثّق. لم يتم إنشاء Functions أو الجداول أو Events أو API scopes في حساب فعلي، ولم يتم نشر أي شيء. Cloudflare لا يزال المسار الحالي.

المراجع الرسمية:
- REST وQuery JSON: https://appwrite.io/docs/apis/rest
- TablesDB endpoints: https://appwrite.io/docs/references/cloud/server-rest/tablesDB
- Transactions وحد الخطة Free: https://appwrite.io/docs/products/databases/tablesdb/transactions
- Function triggers وdynamic key: https://appwrite.io/docs/products/functions/develop
- Event execution: https://appwrite.io/docs/products/functions/execute
