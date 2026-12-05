# بناء تطبيق Android (APK تجريبي)

هذا المستند يشرح تحويل واجهة `web/` الحالية إلى APK تجريبي قابل للتثبيت باستخدام Capacitor، مع الحفاظ على واجهة عربية RTL وعلى السلوك المحلي الحالي.

## نطاق هذه الحزمة

- التطبيق غلاف WebView محلي للواجهة الحالية فقط.
- لا يتصل بخادم، ولا يسجل الدخول، ولا يستدعي أي نموذج، ولا يرسل مسودات.
- لا توجد مفاتيح API أو أسرار أو بيانات اعتماد داخل التطبيق.
- لا توجد خدمات مدفوعة، ولا اشتراكات، ولا فوترة، ولا ترقية تلقائية، ولا مزود احتياطي مدفوع.
- لا يوجد اتصال بـ Cloudflare أو D1، ولا migrations، ولا نشر Workers، ولا تفعيل provider adapters.
- المسودات تبقى في `localStorage` داخل WebView على الجهاز فقط.

## لماذا Capacitor 8.6.3؟

الواجهة ملفات HTML/CSS/JS ثابتة بلا اعتماديات أمامية. Capacitor هو الأنسب لأن:

- يحزم `web/` كما هي داخل أصول Android دون إعادة كتابة الواجهة أو كسر RTL.
- لا يضيف إطار عمل أمامي أو شبكة أو SDK مدفوعًا.
- يوفّر مشروع Android قياسيًا بـ Gradle ويمكن بناؤه بأدوات مجانية بالكامل.
- يستخدم `https://localhost` الداخلي لتحميل الأصول المحلية، مع تعطيل mixed content.

تم تثبيت الإصدار `8.6.3` بدل الإصدار 9 لأنه يحتفظ بـ `compileSdk 36` و`Gradle 8.14.3` و`AGP 8.13.0`، وهي سلسلة أكثر استقرارًا من `compileSdk 37` و`AGP 9.4` في الإصدار 9 عند تاريخ هذا التغيير. لا توجد إضافات Capacitor مثبتة.

## المتطلبات

- Node.js 22 أو أحدث (يستخدم CI الإصدار 24).
- JDK 21.
- Android SDK:
  - Platform 36
  - Build-Tools 36.0.0
  - Platform-Tools
- متغير `ANDROID_HOME` أو `ANDROID_SDK_ROOT` يشير إلى SDK.

على Debian/Ubuntu يمكن تثبيت Java وAndroid command-line tools يدويًا. لا يلزم Android Studio لبناء APK تجريبي.

## خطوات البناء

```sh
npm ci
npm run android:sync
npm run android:build:debug
```

المخرجات:

```text
android/app/build/outputs/apk/debug/app-debug.apk
```

يمكن أيضًا تشغيل Gradle مباشرة:

```sh
cd android
./gradlew --no-daemon assembleDebug
```

على Windows استخدم `gradlew.bat` بدل `./gradlew`.

## التثبيت على جهاز أو محاكي

```sh
adb install -r android/app/build/outputs/apk/debug/app-debug.apk
```

هذا APK موقّع بمفتاح debug الافتراضي فقط. لا يصلح للنشر في المتاجر، ولا توجد إعدادات توقيع release في هذا المستودع.

## CI مجاني

ملف `.github/workflows/android-debug-apk.yml` يبني APK على `ubuntu-latest` من GitHub-hosted runners المجانية.

- يعمل عند فتح PR إلى `main` يمس ملفات الواجهة أو Android أو إعدادات الحزمة، أو يدويًا عبر `workflow_dispatch`.
- يثبت Node 24 وJDK 21 وAndroid SDK Platform 36.
- يشغّل `npm ci` ثم `npm run check` و`npm test` ثم `npm run android:sync` ثم `assembleDebug`.
- يرفع الملف باسم artifact: `ai-council-debug-apk` لمدة 14 يومًا.
- لا يستخدم أسرارًا ولا يقرأ `secrets.*`، وصلاحية العملية `contents: read` فقط.

## إعدادات الأمان في الحزمة

- `android:supportsRtl="true"` للحفاظ على اتجاه الواجهة العربية.
- `android:usesCleartextTraffic="false"` لمنع HTTP غير المشفر.
- `android:allowBackup="false"` لمنع نسخ بيانات التطبيق احتياطيًا خارج الجهاز.
- `webContentsDebuggingEnabled: false` في `capacitor.config.json`.
- لا توجد إضافات Cordova/Capacitor، ولا Firebase، ولا Google Services، ولا SDK فوترة أو إعلانات.
- لا توجد عناوين `fetch` أو `XMLHttpRequest` أو `WebSocket` في `web/app.js`.

صلاحية `android.permission.INTERNET` موجودة لأنها جزء من قالب Capacitor المحلي. التطبيق لا يحتوي أي استدعاء شبكي أو مزود، وحركة النص العادي (cleartext) معطلة.

## نتائج التحقق المحلي

تم البناء محليًا في بيئة Debian 13 باستخدام:

- Node.js `24.22.3`
- OpenJDK `21.0.13.1`
- Android SDK Platform `36` وBuild-Tools `36.0.0`
- Gradle `8.14.3`
- Android Gradle Plugin `8.13.0`
- Capacitor `8.6.3`

نتيجة `./gradlew --no-daemon assembleDebug`: `BUILD SUCCESSFUL`.

APK الناتج: `android/app/build/outputs/apk/debug/app-debug.apk`

- الحجم: 4,137,389 بايت (حوالي 4.0 ميغابايت).
- SHA-256: `240df834dd6fc7bb4aa08097bfc22c06b24e7a98feca1b234c736593b51f6688`.
- اسم الحزمة: `com.salattime.aicouncil`، الإصدار `0.6.0` (versionCode 1).
- تم التأكد من وجود `assets/public/index.html` و`app.js` و`styles.css` داخل APK.

## القيود المعروفة

- الواجهة أولية ومحلية. لا يوجد backend أو API أو auth أو استدعاء نماذج حقيقي.
- لا توجد قاعدة بيانات أو مزامنة أو حسابات مستخدمين.
- المسودات محلية فقط وقد تُفقد عند مسح بيانات التطبيق.
- أيقونة التطبيق وشاشة البداية هما الافتراضيتان من قالب Capacitor، وتحتاجان هوية بصرية قبل أي إصدار.
- لا يوجد build release موقّع، ولا AAB، ولا نشر على متجر.
- لا يتم إرفاق APK داخل المستودع؛ الملف ناتج بناء ويُرفع كـ CI artifact فقط.

## استكشاف الأخطاء

- `SDK location not found`: اضبط `ANDROID_HOME` أو أنشئ `android/local.properties` يحتوي `sdk.dir=/path/to/android-sdk` (الملف مستبعد من Git).
- فشل Gradle بسبب Java: تأكد أن `java -version` يعرض 21.
- فشل `npm ci` بسبب Node: استخدم Node 22 أو أحدث.
- فشل تنزيل Gradle: تحقق من الوصول إلى `services.gradle.org` أو استخدم cache محليًا.
