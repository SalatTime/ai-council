# تصميم دفتر حصة Workers AI بوحدة Neurons — مسودة غير مفعّلة

**التاريخ:** 5 ديسمبر 2026  
**الحالة:** تصميم هندسي فقط؛ لا migration جديدة مطبقة، ولا Cloudflare binding أو token أو Worker حي.

## 1. لماذا نحتاج وحدة مستقلة؟

دفتر الحصص الحالي يسجل عدد الطلبات وتوكنات الإدخال/الإخراج الخام. حد Workers AI المجاني هو 10,000 Neurons يوميًا، وأسعار GLM-4.7-Flash المنشورة مختلفة بين الإدخال والإخراج. لا يمكن تمثيل هذا الحد في token_limit من دون خلط وحدات غير متجانسة.

المصدر الرسمي يذكر:
- 5,500 Neurons لكل مليون input tokens.
- 36,400 Neurons لكل مليون output tokens.
- إعادة ضبط الحد المجاني اليومي عند 00:00 UTC.

## 2. الوحدة الحسابية

استخدم وحدات صحيحة micro_neurons، حيث:

1 micro_neuron = 0.000001 Neuron

وبذلك:
- input: 5,500 micro_neurons لكل input token.
- output: 36,400 micro_neurons لكل output token.
- سقف اليوم: 10,000,000,000 micro_neurons.

المعادلة:
actual_units = (input_tokens * 5500) + (output_tokens * 36400)

كل القيم أعداد صحيحة؛ لا floating-point rounding في مسار الحصة.

للحجز المسبق:
estimated_units = (conservative_input_token_bound * 5500) + (max_output_tokens * 36400)

يجب أن يكون conservative_input_token_bound حدًا أعلى موثقًا، لا مجرد تخمين متوسط. حد أحرف prompt الحالي وحده لا يكفي للغة العربية أو Unicode؛ أي estimator جديد يجب أن يأخذ UTF-8 byte length، ورسائل النظام/الأدوار، ورموز القالب الداخلية، وهامشًا تحفظيًا في الحسبان. إن تعذر وضع حد أعلى موثوق، لا يُفعّل النموذج.

## 3. امتداد قاعدة البيانات المقترح

هذه أسماء تصميمية أولية وليست migration جاهزة للتطبيق:

### provider_quota_windows
- quota_unit: tokens أو micro_neurons.
- unit_limit, used_units, reserved_units: أعداد صحيحة غير سالبة.
- إبقاء request_limit, used_requests, reserved_requests.
- إبقاء input_tokens وoutput_tokens كبيانات وصفية/تدقيقية خام منفصلة.

### quota_reservations
- quota_unit.
- estimated_units.
- actual_units.
- إبقاء estimated_tokens, actual_tokens, input_tokens, output_tokens كقيم توكن خام.
- يجب أن تطابق وحدة الحجز وحدة نافذة الحصة، ويرفض DB أي عدم تطابق.

### Migration/backfill
- تحويل كل نافذة حالية إلى quota_unit='tokens'.
- unit_limit=token_limit, used_units=used_tokens, reserved_units=reserved_tokens.
- تحقق بعد الترحيل من تساوي القديم والجديد لكل صف قبل السماح باستعمال migration.
- لا تغيير مباشر على D1 الإنتاج؛ migration تمر أولًا في SQLite ثم D1 staging مستقلة.

## 4. معاملات الانتقال الذرية

### Reserve
- فحص حالة المزود والفوترة والأدلة والحصة الحالية.
- تأكيد quota_unit يطابق النافذة.
- تأكيد used_units + reserved_units + estimated_units <= unit_limit.
- فحص request limits والقفل العالمي للحجز المعلق كما هو الآن.
- زيادة reserved units والطلبات في معاملة قاعدة البيانات نفسها.

### Dispatch
- تثبيت dispatch marker قبل الشبكة، تمامًا كما في 0008.
- لا يُستدعى adapter قبل تأكيد marker.

### Settle
- التحقق من model ID والرد وusage.
- حساب actual_units من input/output tokens بالأسعار السارية.
- إزالة estimated units من الحجز، وإضافة actual units للاستهلاك؛ وتسجيل raw token usage في حقوله.
- إذا تجاوز الاستهلاك الفعلي الحجز، يوقف المزود فورًا ويُعلّم تجاوز الحصة. لا نسمح بطلب تالٍ.
- غياب usage أو اختلاف model ID أو فساد الاستجابة يحول النتيجة إلى unknown/hold، ولا يطلق الحجز.

### Unknown / release
- timeout أو انقطاع بعد dispatch أو نتيجة مجهولة: تبقى الوحدات المحجوزة محفوظة، ويظل المزود متوقفًا.
- يسمح بالتحرير فقط إذا أثبت adapter أن الطلب لم يُرسل.
- لا retry ولا fallback ولا refund تلقائي لحالة مجهولة.

## 5. نافذة الحصة اليومية

- window id = التاريخ UTC بصيغة YYYY-MM-DD.
- reset = 00:00 UTC، وليس منتصف الليل المحلي في الجزائر.
- لا تنتقل reservations المعلقة إلى النافذة الجديدة.
- قفل الحجز المعلق على مستوى المزود يبقى قائمًا عبر تبدل نافذة الحصة.
- إذا تعذر التحقق من عداد Cloudflare أو وقت reset، تكون quota_state = unknown ويُحجب الاستدعاء.

## 6. عقد Adapter المقترح

- معرف واحد مسموح فقط في البداية: @cf/zai-org/glm-4.7-flash.
- REST endpoint ثابت على نطاق Cloudflare API، مع account ID محدد من إعداد الخادم وAPI token داخل Worker secret فقط.
- رفض أي model ID يرسله العميل أو أي alias أو redirect.
- fetch يجب أن يمرر AbortSignal من مهلة البوابة. عند الإلغاء لا نعتبر أن المعالجة البعيدة توقفت؛ unknown/hold يظل هو السلوك الافتراضي.
- stream=false لضمان وصول usage النهائي قبل settlement.
- store=false حيث يقبله النموذج، مع إبقاء logging/caching/observability لمحتوى الطلبات معطلة.
- تحليل استجابة موحدة والتحقق من model, choices[0].message.content, usage.prompt_tokens, usage.completion_tokens.
- يجب أن تكون قيم usage أعدادًا صحيحة غير سالبة، وأن يطابق model ID المعرف الثابت. لا نُسوي حصة بناء على قيمة ناقصة.
- لا retries مطلقًا. أي HTTP error بعد إرسال الطلب يحتفظ بالحجز ويوقف المزود حتى مراجعة الحالة.

## 7. الاختبارات المطلوبة قبل أي تفعيل

1. تحويل مليون input token إلى 5,500,000,000 micro_neurons، ومليون output token إلى 36,400,000,000.
2. التحقق من الجمع المختلط للإدخال والإخراج دون floating-point.
3. رفض نافذة tokens عند محاولة حجز micro_neurons والعكس.
4. اختبار migration backfill ومساواة counters قبل/بعد.
5. ضغط تزامني يثبت حجزًا واحدًا فقط عند قرب الحد اليومي.
6. settlement يقلل الحجز ويحسب usage الفعلي بوحدة الموارد، مع إبقاء raw token audit صحيحًا.
7. actual usage يتجاوز estimate: إيقاف المزود قبل أي طلب تالٍ.
8. timeout بعد dispatch أو missing usage: unknown/hold وحفظ أسوأ حجز محافظ.
9. failed audit write rolls back settlement and unit counters.
10. اختبار remote D1 concurrency وreset boundary مستقل عن SQLite؛ لا يُفترض أن SQLite يثبت D1.

## 8. بوابة التفعيل

لا يضاف model إلى provider_models، ولا يُستبدل createDisabledAdapters، حتى تتحقق جميع الشروط:
- حساب Cloudflare Free مؤكد من لوحة الحساب، ولا بطاقة ولا Workers Paid ولا AI Gateway Unified Billing/credit route.
- عداد 10,000 Neurons اليومي وموعد reset موثقان لحساب المستخدم.
- اكتمال migration الوحدة واختبارات CI وD1 staging.
- مراجعة مفاتيح API/صلاحياتها وعدم كشفها.
- الموافقة البشرية النهائية على تفعيل نموذج واحد واختبار محدود.

**الحالة الآن:** لا migration 0009، ولا adapter حي، ولا Workers AI binding، ولا provider نشط. هذه وثيقة تصميم لا تفتح باب استدعاء.
