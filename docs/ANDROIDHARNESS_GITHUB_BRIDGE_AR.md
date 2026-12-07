# جسر AndroidHarness عبر GitHub — Issue #45

**الحالة الحالية:** جرى التحقق من تعليقي الأمر والإيصالين الخاصين باختبار status وdry_run على Issue #45. هذا يثبت وجود الإيصالات في GitHub، لكنه لا يقدم تصديقًا تشفيريًا على أن الجهاز نفسه هو من نشرها. تمت إضافة بروتوكول heartbeat إلى هذا الفرع؛ لم يثبت بعد أن تطبيق AndroidHarness وجدولته يستعملانه.

## لماذا هذا الجسر؟

لا يحتوي مستودع AI Council على مصدر تطبيق AndroidHarness نفسه، ولا تتوفر في جلسة ChatGPT قناة تحكم مباشرة بجهاز Android. يستخدم الجسر GitHub كصندوق بريد عام محدود، ولا ينفذ أوامر shell أو نماذج أو مهام وكلاء.

صندوق البريد الوحيد هو:
https://github.com/SalatTime/ai-council/issues/45

## الاستطلاع والأوامر

من جذر المستودع:

    npm run androidharness:poll

أو بعد آخر تعليق عالجه Harness:

    node scripts/androidharness-github-bridge.mjs poll --after COMMENT_ID

يقوم الاستطلاع بقراءة Issue #45 دون Authorization header. يعيد:
- commands: أوامر المالك المقبولة.
- rejected: أوامر غير صالحة.
- heartbeats: نبضات دورية صالحة.
- rejectedHeartbeats: نبضات غير صالحة.
- hourlyAssessment: حالة التحقق من التسلسل. تبقى false حتى تتوفر نبضتان صالحتان على الأقل.
- nextAfterCommentId: أكبر تعليق تمت رؤيته.

على Harness أن يحفظ نتائج الأوامر والرفض والنبضات محليًا بصورة دائمة أولًا، ثم يحفظ nextAfterCommentId كآخر خطوة. لا يتقدم بالمؤشر قبل الحفظ.

الأوامر الواردة المسموحة ما زالت اثنين فقط:
- /ah-v1 {"action":"status"}
- /ah-v1 {"action":"dry_run"}

أي إجراء آخر، أو shell command أو prompt أو dispatch أو deploy مرفوض.

## بروتوكول heartbeat الساعي

أضاف هذا الفرع صيغة ثابتة للنبضات الصادرة من Harness بعد تشغيل دورة محلية مجدولة. لا تضف heartbeat يدويًا لمجرد اختبار الجسر؛ يجب أن يصدر مرة واحدة فقط بعد أن ينفذ المجدول دورة status ثم dry_run ويحفظ نتيجتها.

بادئة التعليق:

    /ah-heartbeat-v1 

الحمولة المطلوبة، دون أي حقول إضافية:

    {
      "instanceId": "UUID عشوائي ثابت لهذا التثبيت، لا معرّف عتاد",
      "runId": "UUID جديد لكل دورة",
      "sequence": 1,
      "scheduler": "work_manager",
      "intervalMinutes": 60,
      "scheduledFor": "2026-12-08T08:00:00.000Z",
      "startedAt": "2026-12-08T08:00:15.000Z",
      "completedAt": "2026-12-08T08:01:00.000Z",
      "nextScheduledAt": "2026-12-08T09:00:00.000Z",
      "status": "completed",
      "summaryCode": "DRY_RUN_READY",
      "checks": ["status", "dry_run"]
    }

القيم المقيدة:
- scheduler: work_manager أو alarm_manager فقط.
- intervalMinutes: الرقم 60 بالضبط.
- status: completed أو blocked أو failed.
- summaryCode: أحد الرموز الثابتة المعتمدة في جسر الإيصالات.
- checks: بالترتيب status ثم dry_run.
- جميع الأوقات ISO-8601 UTC. nextScheduledAt يجب أن يبعد ساعة بالضبط عن scheduledFor وأن يكون بعد completedAt.
- instanceId: UUID عشوائي يُنشأ مرة واحدة ويُحفظ محليًا. لا ترسل Android ID أو serial أو IMEI أو أي معرّف عتاد.
- runId: UUID جديد لكل تشغيل، وsequence رقم دائم متزايد لا يعاد استخدامه.

بعد تنفيذ الدورة وحفظ سجلها محليًا، يمرر Harness الحمولة إلى CLI:

    GITHUB_TOKEN="$TOKEN_FROM_ENCRYPTED_LOCAL_STORE" node scripts/androidharness-github-bridge.mjs heartbeat "$HEARTBEAT_JSON"

يجب أن يأتي TOKEN من مخزن الأسرار المشفر الموجود في Harness فقط. لا يُنشأ Token جديد ولا يُطبع ولا يُحفظ في المستودع أو الحمولة.

## متى نقول إن التشغيل الساعي مثبت؟

دالة assessHourlyHeartbeatSequence في هذا الفرع لا تعتبر نبضة واحدة إثباتًا. تتطلب نبضتين صالحتين على الأقل، من instanceId واحد، بتسلسل متتالٍ، ومواعيد مجدولة تفصل بينها ساعة بالضبط، وبدءين فعليين يفصل بينهما من 45 إلى 75 دقيقة. التشغيل المحجوب بأمان يمكن أن يثبت أن المجدول استيقظ وسجل نتيجة؛ التشغيل الفاشل لا يحتسب دورة سليمة.

هذا التحقق يقيس بيانات أبلغ عنها التطبيق ولا يقدم hardware attestation أو تصديقًا مستقلاً على سلامة الجهاز. ظهور التعليقات تحت حساب GitHub نفسه لا يثبت وحده أي تطبيق أنشأها. لا تكتب بيانات حساسة أو logs أو paths أو نصوص مهام في heartbeat.

## إيصالات الاختبار السابقة

على Issue #45 توجد أوامر status وdry_run بالتعليقين:
- 7497481084
- 7497481761

وتوجد إيصالات مكتملة بالتعليقين:
- 7497580220
- 7497581897

تم التحقق من نصوص هذه التعليقات وارتباط كل إيصال بمعرّف الأمر الصحيح. لا تعتبر هذه الإيصالات وحدها إثباتًا للجدولة الساعية أو لاستمرارية التطبيق.

## ما الذي لا يزال يتطلب AndroidHarness نفسه؟

- دمج استدعاء poller/heartbeat في مصدر تطبيق AndroidHarness.
- إعداد periodic scheduler داخل التطبيق وتحديد ما إذا كان WorkManager أو AlarmManager هو المنفذ الحقيقي.
- حفظ instanceId وsequence وسجل الدورة محليًا بصورة ذرية.
- تشغيل أول heartbeat آلي، ثم انتظار heartbeat لاحق من دون تدخل يدوي.
- اختبار إعادة تشغيل الهاتف/التطبيق وقيود البطارية والتأكد من عدم تكرار الدورة أو فقدان المؤشر.

لا توجد في مستودع AI Council ملفات مصدر AndroidHarness أو إعداد WorkManager الخاص به. لذلك لا يمكن لهذا الفرع وحده تثبيت المجدول على الهاتف أو تشغيله. يبقى كل PR جديد Draft، ولا توجد عمليات merge أو نشر أو provider inference أو dispatch.

## روابط

- Issue #45 — صندوق المصافحة والنبضات:
  https://github.com/SalatTime/ai-council/issues/45
- PR #49 — جسر الأوامر ومؤشر التعليقات الدائم:
  https://github.com/SalatTime/ai-council/pull/49
