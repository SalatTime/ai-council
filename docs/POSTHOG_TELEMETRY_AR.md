# مراقبة AI Council عبر PostHog EU

## الحالة الافتراضية

تكامل PostHog اختياري ومغلق افتراضيًا. غياب الإعدادات لا يمنع تشغيل الواجهة أو بناء APK. لا تُرسل أحداث حتى يفعّل مالك المستودع المتغير `POSTHOG_TELEMETRY_ENABLED=true` بعد التحقق بنفسه من عدم وجود بطاقة أو فوترة أو دفع تلقائي أو مسار مدفوع في الحساب.

المشروع المستهدف: `AI Council`، المنطقة: EU، مضيف الاستقبال المعتمد: `https://eu.i.posthog.com`.

## ما الذي يمكن إرساله؟

أسماء أحداث ثابتة ومحدودة فقط:

- `app opened`
- `screen opened` مع اسم الشاشة من قائمة ثابتة
- `draft saved locally`
- `draft cleared locally`
- `theme changed` مع `dark` أو `light`
- `client error observed` مع نوع خطأ عام ومصدر ثابت فقط

لكل حدث معرّف عشوائي مؤقت للجلسة، ويُرسل `$process_person_profile=false` لمنع إنشاء ملف شخص. لا يتم التعرف على المستخدم أو ربط الأحداث ببريد أو حساب.

## ما الذي يُمنع إرساله؟

لا ترسل هذه الطبقة نصوص الأسئلة أو المسودات، مخرجات النماذج، محتوى البحث، أسماء المستخدمين، البريد، أرقام الهواتف، عناوين URL أو المُحيل، نص رسائل الأخطاء، stack traces، أسماء الملفات، مفاتيح API، الأسرار، أو الشيفرة المصدرية.

لا يوجد autocapture أو pageview تلقائي أو Session Replay أو التقاط Console أو Performance. لا تستخدم Group Analytics لأنها ميزة مدفوعة.

## ضوابط الإيقاف المجاني

- المتغير `POSTHOG_TELEMETRY_ENABLED` يجب أن يساوي حرفيًا `true` كي يتم تفعيل الإرسال.
- عند ترك المتغير غير مضبوط أو تعيينه إلى `false`، يبقى PostHog معطلًا.
- يجب وضع Project Token في GitHub Actions Secret باسم `POSTHOG_PROJECT_TOKEN`؛ لا تضعه في الشيفرة أو ملف إعدادات متعقّب في Git.
- المضيف مثبت على EU داخل سير العمل، ويرفض مولّد الإعدادات أي مضيف آخر.
- عند تفعيل المتغير دون رمز صالح، يفشل إعداد البناء بدل إنتاج APK يعلن تشغيل القياس بصمت.
- فشل الإرسال لا يوقف التطبيق ولا يعيد الطلب تلقائيًا.

## إعداد GitHub عند السماح بالتشغيل

1. افتح المستودع ثم Settings → Secrets and variables → Actions.
2. أضف Secret باسم `POSTHOG_PROJECT_TOKEN` مع Project Token الخاص بمشروع AI Council.
3. لا تضف المتغير التالي إلا بعد التأكد يدويًا من عدم وجود بطاقة أو فوترة تلقائية أو مسار دفع: Repository variable باسم `POSTHOG_TELEMETRY_ENABLED` وقيمته `true`.
4. اترك المتغير غير موجود أو `false` لإبقاء القياس متوقفًا.

رمز PostHog هنا Project Token مخصص للاستعمال من العميل، وليس مفتاح مزود نموذج. سيظهر في إعدادات APK المفعّل ويمكن استخراجه من التطبيق؛ لذلك يجب اعتباره عامًا، وعدم إعادة استخدامه لأي صلاحيات إدارية.

## واجهة API

يستخدم التنفيذ endpoint الموثق المتوافق مع الالتقاط القديم `POST https://eu.i.posthog.com/i/v0/e/`، لأن طبقة الواجهة الحالية HTML/JavaScript ثابتة ولا تحتوي SDK مثبتًا. تظل الحمولة محدودة وتستخدم المعرّف العشوائي و`$process_person_profile=false`. عند إضافة SDK رسمي لاحقًا يجب اتباع وثائق Capacitor الحالية واختبار الحزمة على Android.

المراجع:
- https://posthog.com/docs/api/capture
- https://posthog.com/docs/data/anonymous-vs-identified-events
- https://posthog.com/docs/libraries/capacitor
