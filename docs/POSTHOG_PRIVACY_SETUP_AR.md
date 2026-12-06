# إعداد PostHog بخصوصية وحدود مجانية واضحة

## حالة المشروع المتصل

المشروع النشط في PostHog هو **AI Council**، رقم المشروع \`385055\`، والمنطقة \`EU\`، ومضيف الاستقبال:

\`https://eu.i.posthog.com\`

لقطة الفوترة التي تمت قراءتها حاليًا:
- الخطة: `Free`، ولا يوجد اشتراك نشط.
- استخدام الأحداث في الفترة الحالية: `0 / 1,000,000` حدث.
- حقل `custom_limits_usd` فارغ؛ لم يتم ضبط سقف إنفاق مخصص.

هذا يثبت أن المشروع على الخطة المجانية الآن، لكنه **لا يثبت وجود قاطع إنفاق يمنع أي رسوم بعد تجاوز الحد المجاني**. لهذا السبب يبقى Telemetry معطلًا إلى أن يُضبط حد فوترة صلب من لوحة PostHog، أو يُثبت مسار مجاني لا يسمح بالتحول إلى استخدام مدفوع. لا تفترض أن إعداد المشروع على Free وحده يكفي.

القيم التي تمت قراءتها من إعدادات المشروع الحالي (دون تعديلها):

- \`anonymize_ips = true\`: يتخلص PostHog من عنوان IP قبل التخزين.
- \`session_recording_opt_in = false\`: Session Replay معطل.
- \`capture_console_log_opt_in = false\`: لا يجمع Console logs.
- \`capture_performance_opt_in = false\`: لا يجمع بيانات الأداء أو طلبات الشبكة تلقائيًا.
- \`capture_dead_clicks = false\`: لا يجمع dead-click events.
- لا يوجد SDK Auto-capture في تطبيق AI Council؛ التطبيق يستخدم قائمة أحداث يدوية محدودة فقط.

## الأحداث المسموحة

لا يرسل التطبيق إلا هذه الأحداث وأقل قدر محدد من الخصائص:

| الحدث | الخصائص المسموحة |
|---|---|
| \`app opened\` | لا شيء إضافي |
| \`screen opened\` | اسم شاشة من القائمة الثابتة |
| \`draft saved locally\` | لا شيء إضافي |
| \`draft cleared locally\` | لا شيء إضافي |
| \`theme changed\` | \`dark\` أو \`light\` فقط |
| \`client error observed\` | مصدر ثابت ونوع خطأ ثابت |

كل حدث يحمل إصدار التطبيق والمنصة ومعرّفًا عشوائيًا للجلسة فقط. \`process_person_profile=false\` يمنع إنشاء أو تحديث ملف شخص من هذه الأحداث، وتُرسل خاصية \`$geoip_disable=true\` لإيقاف GeoIP enrichment لكل حدث، إضافة إلى إعداد \`anonymize_ips=true\` الموجود في المشروع.

ممنوع إرسال:
- نص سؤال المستخدم أو أي prompt أو إجابة نموذج.
- سجلات التفكير أو المخرجات الداخلية.
- البريد أو الاسم أو معلومات الحساب.
- API keys أو access tokens أو cookies.
- stack traces أو رسائل أخطاء قد تحتوي نص المستخدم أو تفاصيله.
- ملفات أو source code أو محتوى المحادثة.

## حدود الإرسال

- استخدام Capture API v1 الرسمي في EU: \`POST https://eu.i.posthog.com/i/v1/analytics/events\`.
- طلب HTTPS فقط، وبدون cookies.
- لا توجد retries تلقائية.
- طابور الذاكرة محدود بـ 16 حدثًا، ويُرسل حدث واحد في كل مرة.
- إذا أعاد PostHog خطأ حصة/فوترة، أو أي HTTP غير ناجح، أو نتيجة حدث غير صالحة، أو انقطع الاتصال بعد بدء الطلب بصورة ملتبسة، يوقف التطبيق Telemetry ويحفظ قفلًا حتى الشهر التالي. لا يحاول إعادة إرسال الحدث.
- إذا تعذر التخزين المحلي اللازم لحفظ قفل الحصة، يبقى Telemetry معطلًا.

## التفعيل اليدوي في GitHub

الإعداد الافتراضي في المصدر وAPK هو **معطل**. لا يُفعّل حتى التأكد من حدود الفوترة المجانية في مشروع PostHog.

في GitHub repository:

1. افتح **Settings → Secrets and variables → Actions → Secrets**.
2. أضف Secret باسم \`POSTHOG_PROJECT_TOKEN\` وضع فيه Project Token الخاص بمشروع AI Council (يبدأ عادةً بـ \`phc_\`، وليس Personal API Key).
3. افتح تبويب **Variables** وأضف \`POSTHOG_TELEMETRY_ENABLED=true\`.
4. شغّل workflow **Android debug APK** بعد التأكد من وجود Billing Limit يمنع أي تكلفة فوق الحد المجاني.

الـProject Token مُعدّ أصلًا للاستخدام من تطبيقات العميل، لكننا نمرره للبناء من Secret حتى لا يُكتب في ملفات المصدر أو Git. لا تضف Personal API Key ولا تضع Token في المحادثة.

إذا غاب أحد الشرطين، يرفض مولّد الإعداد التفعيل ويظل الملف المولّد بلا Token أو Host. ومع ذلك، لا تضبط `POSTHOG_TELEMETRY_ENABLED=true` قبل وجود سقف فوترة يمنع التكلفة فوق المجاني. يحتاج كل APK جديد إلى إعادة البناء بعد تغيير المتغيرات.

## ما لم يتم فعله

- لم تُفعّل Telemetry في APK الذي تم فحصه؛ إعداد PostHog فيه \`enabled=false\`.
- لم نغيّر إعداد IP anonymization أو Session Replay أو غيرها من إعدادات PostHog؛ القيم أعلاه كانت مفعلة أصلًا.
- لم نتحقق من حالة الخطة/الفوترة الخاصة بحساب PostHog، لذلك لا نزعم أن أي استخدام إضافي مجاني. أبقِ Telemetry معطلًا حتى تثبت الحد المجاني.

## الوثائق الرسمية

- https://posthog.com/docs/api/capture-v1
- https://posthog.com/docs/privacy/data-collection
- https://posthog.com/docs/privacy/data-storage
- https://posthog.com/docs/billing/estimating-usage-costs
