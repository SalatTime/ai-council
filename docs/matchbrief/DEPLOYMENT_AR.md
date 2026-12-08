# ملاحظات النشر

## الحالة: لم يتم النشر

هذا الفرع **لا ينشر** أي شيء. الأمور التالية لم تُلمس عمدًا:

- لم تُنشأ قاعدة بيانات أو مجموعة في Appwrite.
- لم يُستبدل موقع Appwrite أو يُعاد استخدامه.
- لم تُنشر دالة Appwrite.
- لم يُشترَ نطاق.
- لم تُفعّل استضافة مدفوعة أو واجهة مدفوعة.
- لم يُوصل مزود دفع.
- لم يُنفّذ نشر إنتاجي أو تجريبي.

مشروع Appwrite الحالي مذكور أنه عند حد الموارد المجانية ويحتوي قاعدة بيانات AI Council التجريبية القديمة. لا تضف مجموعات MatchBrief إليه، ولا تستخدم جداول `council-core`.

## مسار Neon التجريبي (الحالي)

فرع MatchBrief التجريبي هو الفرع الفرعي `matchbrief-staging`
(`br-broad-dream-bhmo7ajm`)، ونقطة النهاية `ep-lucky-shape-bhptx11e`، في مشروع
`aivendormap-cloud` (`curly-mode-97320160`) وقاعدة البيانات `aivendormap`.
والفرع الأب هو `br-rapid-cell-bhjsgto7`.

الفرع `br-rapid-cell-bhjsgto7` مع نقطة النهاية `ep-winter-pond-bhi21lol` هو
الفرع الافتراضي/الأب القديم الخاص بـ AIVendorMap. لا تشغّل ترحيل `matchbrief`
عليه، ولا توجّه حركة Auth أو Data API الخاصة بـ MatchBrief إليه، ولا تكتب صفوف
MatchBrief هناك.

أظهرت فحوصات للقراءة فقط بتاريخ 2026-12-08 أن الفرع الفرعي يحتوي بالفعل على
مخطط `matchbrief` وNeon Auth وواجهة Data API مع كشف `matchbrief` فقط. لا تزال
المعاينة الثابتة على Render تخدم commit الأب `52a44d1`، لذلك PR #61 غير منشور.
لم يغيّر هذا المستودع أي إعداد بعيد.

عناوين المصادقة وواجهة البيانات العامة للفرع الفرعي:

- `https://ep-lucky-shape-bhptx11e.neonauth.c-10.eu-central-1.aws.neon.tech/aivendormap/auth`
- `https://ep-lucky-shape-bhptx11e.apirest.c-10.eu-central-1.aws.neon.tech/aivendormap/rest/v1`

هذه قيم عامة وليست أسرارًا. لا تضع سلسلة اتصال قاعدة البيانات أو أي مفتاح في
المتصفح. تبقى `PAYMENT_ENABLED` مساوية لـ `false`.

تم تشديد `db_extra_search_path` إلى `matchbrief` فقط، وأكدت القراءة الخلفية
بقاء `db_anon_role`=`anon` و`db_max_rows`=`100` و`db_schemas`=`[matchbrief]`
وOpenAPI معطلاً وCORS على أصل Render الدقيق `https://matchbrief-pilot.onrender.com`
والمجاميع معطلة وتوقيت الخادم معطلاً. لم يغيّر هذا المستودع أي إعداد بعيد. راجع
[NEON_STAGING.md](NEON_STAGING.md) للتفاصيل الكاملة.

## الشروط المسبقة قبل أي نشر

1. يؤكد المالك أن مشروع أو قاعدة MatchBrief منفصلة مسموحة ضمن حصة الطبقة المجانية.
2. يتحقق المالك من حدود خطة Appwrite المجانية الحالية في لوحة التحكم ويسجلها في [FREE_TIER_QUOTAS_AR.md](FREE_TIER_QUOTAS_AR.md).
3. يأخذ مالك النشر السابق نسخة احتياطية من موقع Appwrite وأي بيانات قد تُستبدل.
4. يتوفر نشر تراجع (rollback) مجرّب.
5. تنجح المعاينة المحلية الكاملة في العروض 320 و360 و768 و1024 و1440.
6. لا يوجد أي سر في المستودع أو في مصدر المتصفح.
7. يوافق المالك صراحة على الاستبدال المرحلي للموقع.

## 1. إعداد التكوين العام

المتصفح يحتاج فقط إلى نقطة نهاية Appwrite العامة ومعرّف المشروع. أنشئ `marketplace/js/config.js` خاصًا بالنشر أو احقن القيم وقت البناء:

```js
export const config = mergeConfig({
  mode: "appwrite",
  appwrite: {
    endpoint: "https://cloud.appwrite.io/v1",
    projectId: "PUBLIC_PROJECT_ID",
    databaseId: "matchbrief",
  },
  flags: {
    PAYMENT_ENABLED: false,
    CONTACT_UNLOCK_ENABLED: false,
    MATCH_FUNCTION_ENABLED: false,
    PROVIDER_DISTRIBUTION_ENABLED: false,
    ADMIN_FUNCTION_ENABLED: false,
  },
});
```

لا تضع `APPWRITE_API_KEY` في هذا الملف. لا تضع أي سر خادم في المتصفح.

## 2. تهيئة قاعدة البيانات المنفصلة (للمالك فقط، تجربة أولًا)

```sh
node scripts/provision-matchbrief-appwrite.mjs
```

يطبع هذا الأمر الخطة ولا يكتب شيئًا. للتطبيق يجب على المالك تعيين:

```sh
export APPWRITE_ENDPOINT="https://cloud.appwrite.io/v1"
export APPWRITE_PROJECT_ID="..."
export APPWRITE_API_KEY="..."                  # على الخادم فقط
export MATCHBRIEF_PROVISION_ACK="create-separate-matchbrief-db-only"
node scripts/provision-matchbrief-appwrite.mjs --apply
```

السكربت إضافي فقط: ينشئ قاعدة `matchbrief` ومجموعات `mb_*`، ويتجاوز الموجود، ولا يحذف أو يعدل مجموعة قائمة. يرفض أي قاعدة غير `matchbrief` وأي معرّف مجموعة لا يبدأ بـ `mb_`.

## 3. نشر الدالة المحمية

ابنِ النواة المشتركة أولًا:

```sh
npm run marketplace:build:functions
```

انشر `marketplace/functions/matchbrief-api/` عبر Appwrite CLI أو لوحة التحكم. عيّن متغيرات بيئة الخادم:

| المتغير | مطلوب | الغرض |
| --- | --- | --- |
| `APPWRITE_ENDPOINT` | نعم | نقطة نهاية Appwrite. |
| `APPWRITE_PROJECT_ID` | نعم | معرّف المشروع. |
| `APPWRITE_API_KEY` | نعم | مفتاح خادم بأقل صلاحيات ممكنة. لا يُعرض أبدًا. |
| `APPWRITE_DATABASE_ID` | نعم | يجب أن يكون `matchbrief`. |
| `MATCHBRIEF_MATCH_ENABLED` | نعم | `true` فقط بعد التحقق من الحصة والصلاحيات. |
| `MATCHBRIEF_CONTACT_UNLOCK_ENABLED` | نعم | `true` فقط بعد مراجعة مشاركة جهات الاتصال. |
| `MATCHBRIEF_ADMIN_ENABLED` | نعم | `true` فقط بعد مراجعة تسمية المشرف والإشراف. |

تغلق الدالة افتراضيًا عندما لا يكون المفتاح `"true"` تمامًا.

## 4. تفعيل أعلام العميل بالترتيب المتحقق منه

1. `MATCH_FUNCTION_ENABLED: true` — يمكن توزيع طلبات المشتري.
2. `CONTACT_UNLOCK_ENABLED: true` — يمكن لمقدمي الخدمات إبداء الاهتمام وللمشترين الموافقة.
3. `ADMIN_FUNCTION_ENABLED: true` — تتاح إجراءات الإشراف.

لا تفعّل `PAYMENT_ENABLED`. يجب أن يبقى `false`.

## 5. اختبار الدخان

استخدم بيانات وهمية فقط:

1. سجّل كمشتري وأرسل طلبًا.
2. تأكد من ظهور حتى ثلاث نتائج مع الأسباب.
3. سجّل كمقدم خدمة مرتبط بملف مطابق.
4. تأكد من أن الفرصة لا تحتوي بيانات اتصال.
5. أبدِ الاهتمام.
6. وافق على المقدمة كمشتري.
7. تأكد من أن مقدم الخدمة يرى فقط سجل الاتصال المعتمد.
8. تأكد من تسجيل الطلب والموافقة في سجل التدقيق.
9. أوقف مقدم الخدمة كمشرف وتأكد من خروجه من الدليل.
10. تأكد من عدم إجراء أي طلب شبكة للدفع أو الدفع عند الخروج.

## 6. استبدال الموقع والتراجع

بعد اختبار الدخان فقط:

1. أبقِ نشر موقع Appwrite السابق متاحًا.
2. انشر مجلد `marketplace/` كموقع ثابت.
3. عيّن `siteUrl` العام وعناوين canonical إلى اسم المضيف المتحقق منه.
4. تأكد من إمكانية استعادة الموقع القديم من النشر السابق.
5. راقب الأخطاء وبلاغات الإساءة.

إذا فشل أي شيء، استعد النشر السابق فورًا. لا تحذف الموقع أو قاعدة البيانات السابقة.

## 7. ما يجب تجنبه

- لا تنشر إلى قاعدة بيانات AI Council.
- لا تضف جداول إلى `council-core`.
- لا تفعّل الفوترة أو تنشئ صفحة دفع.
- لا تشترِ نطاقًا.
- لا تستخدم استضافة مدفوعة أو واجهات مدفوعة.
- لا ترفع ملف `.env` أو مفتاح API.
- لا تدّعِ أن التحقق شهادة أمان.
