# جسر AndroidHarness عبر GitHub — Issue #45

**الحالة:** واجهة GitHub فعلية قابلة للاستطلاع من AndroidHarness؛ لم يُثبت بعد أن تطبيق AndroidHarness على الجهاز استطلعها أو أرسل إيصالًا.

## لماذا هذا الجسر؟

لا يحتوي مستودع AI Council على مصدر AndroidHarness نفسه، ولا تتوفر في جلسة ChatGPT أداة اتصال مباشرة بجهاز Android. لذلك يستخدم هذا الجسر GitHub كصندوق بريد مشترك، ويتيح لأي Harness قادر على تشغيل Node.js قراءة الأوامر المحددة والرد عليها.

صندوق البريد الوحيد هو [Issue #45](https://github.com/SalatTime/ai-council/issues/45).

## الاستطلاع

من جذر المستودع:

```sh
npm run androidharness:poll
```

أو بعد آخر تعليق عالجه Harness:

```sh
node scripts/androidharness-github-bridge.mjs poll --after 7485371995
```

يستخدم الاستطلاع GitHub REST API العام لقراءة تعليقات Issue #45، ولا يحتاج رمز GitHub. يعيد الناتج الحقل `nextAfterCommentId` وهو أكبر معرّف تعليق تمت رؤيته، حتى لو كان التعليق نقاشًا عاديًا أو أمرًا مرفوضًا. على Harness أن يحفظ الأوامر والرفض في تخزينه المحلي الدائم أولًا، ثم يثبت هذا المؤشر كآخر خطوة؛ لا يتقدم بالمؤشر قبل حفظ المعالجة، حتى لا يفقد أمرًا عند تعطل التطبيق.

يقبل الجسر فقط التعليقات التي:
- كاتبها GitHub login هو SalatTime.
- يبدأ نصها حرفيًا بالبادئة /ah-v1.
- تحتوي كائن JSON من سطر واحد وبحقل واحد فقط هو action.

## صيغ الأوامر المسموح بها

اطلب حالة Harness:

```text
/ah-v1 {"action":"status"}
```

اطلب تنفيذ محاكاة التخطيط المحلي فقط:

```text
/ah-v1 {"action":"dry_run"}
```

أي حقول أخرى أو نصوص shell أو prompts أو إجراءات نشر أو إرسال نماذج تُرفض. التعليقات العادية لا تُعامل كأوامر.

## إيصال الاستلام والنتيجة

يمكن لـ Harness إرسال إيصال ثابت الصيغة عبر GitHub باستخدام رمز لديه بالفعل:

```sh
GITHUB_TOKEN=<token-in-local-environment> node scripts/androidharness-github-bridge.mjs ack 123456 received DRY_RUN_READY
```

البدائل المسموحة للحالة: received أو completed أو blocked أو failed.

رموز الملخص المسموحة:
- STATUS_READY
- DRY_RUN_READY
- NO_SAFE_TASK
- QUOTA_UNKNOWN
- QUOTA_EXHAUSTED
- DISPATCH_RECONCILIATION_REQUIRED
- ANDROIDHARNESS_UNAVAILABLE
- LOCAL_ERROR

لا يقرأ الجسر الرمز من ملف داخل المستودع، ولا يطبعه، ولا يحفظه. يجب أن يأتي من مخزن أسرار محلي آمن في بيئة Harness أو من حقن متغير بيئي وقت التشغيل. يقبل CLI المتغير GITHUB_TOKEN أو GH_TOKEN. يحتاج الرمز صلاحية كتابة تعليقات Issues فقط. إن لم يتوفر الرمز، يظل الاستطلاع العام متاحًا لكن لا يمكن إرسال الإيصال.

يظهر الإيصال في Issue #45 بهذا الشكل:

```text
/ah-receipt-v1 {"commandCommentId":123456,"status":"received","summaryCode":"DRY_RUN_READY"}
```

## دورة AndroidHarness المقترحة

1. كل ساعة، يستطلع Harness Issue #45 مع after-comment-id المحفوظ.
2. يتحقق من هوية الكاتب والبنية، ثم يتحقق من عدم معالجة comment ID سابقًا.
3. ينفذ فقط status أو dry_run محليًا.
4. يحفظ النتيجة ومعرف الأمر محليًا بصورة دائمة.
5. يرسل إيصالًا من الرموز المعتمدة.
6. يتوقف عند أي حالة صلاحية أو حصة غير مؤكدة؛ لا يطلق محركات النماذج أو OpenHands أو Copilot من خلال هذه النسخة.

## ما الذي لم ينجز؟

- لم يتم تثبيت هذا السكربت داخل تطبيق AndroidHarness؛ يجب أن يستدعيه Harness من بيئته.
- لم يتم إعداد WorkManager أو مؤقت ساعة داخل تطبيق Harness.
- لم يتم التحقق من رمز GitHub محلي على الهاتف.
- لم يصل حتى الآن إيصال من هوية AndroidHarness الفعلية.
- لا ينفذ الجسر المهام أو الأوامر بنفسه، ولا يرسل طلبات إلى المحركات.

لذلك، هذا **جسر GitHub حقيقي من جهة المستودع**، لكنه لا يصبح اتصال جهاز مكتملًا حتى يستطلع Harness التعليق ويرسل إيصالًا.

## روابط المشروع

- طلب مصافحة المتحكم: [Issue #45](https://github.com/SalatTime/ai-council/issues/45)
- تصميم المتحكم: [PR #46](https://github.com/SalatTime/ai-council/pull/46)
- محرك Dry-run: [PR #47](https://github.com/SalatTime/ai-council/pull/47)
- جسر GitHub: [PR #48](https://github.com/SalatTime/ai-council/pull/48)
