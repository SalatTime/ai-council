# إعداد Auth0 Free لمصادقة AI Council — دليل إعداد لا يتطلب أسرارًا في Git

**الحالة:** مرشح موصى به مبدئيًا بعد مراجعة وثائق Auth0 الرسمية في 4 ديسمبر 2026. لم يُنشأ Tenant أو Application أو API بعد، ولم يُجر اتصال بمزود الهوية.

## لماذا Auth0 Free؟

وفق صفحة التسعير الرسمية وقت المراجعة، الخطة Free تكلف 0 دولار، لا تتطلب بطاقة للتسجيل، وتعرض حدًا يصل إلى 25,000 مستخدم نشط شهريًا. يجب عدم الخلط بين التسجيل المجاني واستخدام Custom Domain: صفحة التسعير تنص على أن التحقق بالبطاقة مطلوب للنطاقات المخصصة. لذلك نستخدم نطاق Auth0 الافتراضي فقط ولا نضيف بطاقة أو خطة مدفوعة.

- Pricing: https://auth0.com/pricing
- Sign up: https://auth0.com/signup

تحدد Auth0 حاليًا حدًا أقصى قدره ثلاثة أعضاء في فريق/مستأجر الخطة المجانية؛ هذا حد لأعضاء إدارة Tenant وليس حد المستخدمين النهائيين. قد تتغير الشروط والحدود. يجب إعادة التحقق من صفحة التسعير وقيود الفريق داخل حساب المستخدم قبل إنشاء أي مورد أو تفعيل أي استخدام.

مرجع حد أعضاء Free Tenant (آخر تحديث 20 نوفمبر 2026):
https://support.auth0.com/center/s/article/auth0-tenant-and-team-member-limits-by-subscription-tier

## الإعداد المقترح (يدوي داخل لوحة Auth0)

### 1. إنشاء حساب Free وTenant افتراضي

1. افتح https://auth0.com/signup واختر الخطة المجانية.
2. لا تدخل بطاقة ولا تضف وسيلة دفع.
3. أنشئ Tenant باستخدام نطاق Auth0 الافتراضي، دون Custom Domain.
4. اختر منطقة بيانات مناسبة عند إنشاء Tenant؛ لا يمكن افتراض تغيير المنطقة لاحقًا.
5. لا تنشئ أي Machine-to-Machine application ولا تفعّل Client Credentials.

### 2. إنشاء API خاص بالمجلس

من لوحة Auth0: **Applications → APIs → Create API**.

- Name: `AI Council API`
- Identifier (Audience): `https://ai-council-api.example`
- Signing Algorithm: **RS256** (ضروري، ويجب اختياره عند الإنشاء).
- Token Expiration (Seconds): **3600**.

المعرّف أعلاه URI تعريفي للجمهور فقط؛ لا يلزم أن يكون موقعًا حقيقيًا أو أن يستضيف خدمة. استخدمه كما هو في `OIDC_AUDIENCE` ما لم تقرر تغييره وتحدث إعداد العميل والخادم معًا.

**مهم:** اضبط الحقل الرئيسي `Token Expiration (Seconds)` إلى 3600. لا تعتمد فقط على `Token Expiration For Browser Flows`؛ توضح Auth0 أن هذا الحقل لا يطبق على Authorization Code with PKCE، ويستخدم هذا التدفق قيمة Token Expiration الرئيسية.

مرجع API وRS256 وJWKS:
https://auth0.com/docs/get-started/apis/set-up-api

مرجع انتهاء الرموز:
https://support.auth0.com/center/s/article/How-to-use-Token-Expiration-For-Browser-Flows-Seconds-field-in-API

### 3. إنشاء تطبيق Native للهاتف

من **Applications → Applications → Create Application**:

- النوع: **Native**.
- لا تضف Client Secret إلى التطبيق.
- استخدم Authorization Code Flow with PKCE (S256) فقط.
- Token Endpoint Authentication Method يجب أن يبقى `None`.
- لا تستخدم Implicit Flow أو Resource Owner Password Flow أو Client Credentials.
- لا تطلب `offline_access` في النسخة الأولى؛ لا نحتاج refresh token قبل بناء سياسة تجديد آمنة.
- لا تنشئ Custom Domain.

مراجع:
- https://auth0.com/docs/get-started/authentication-and-authorization-flow/authorization-code-flow-with-pkce
- https://auth0.com/docs/get-started/authentication-and-authorization-flow/authorization-code-flow-with-pkce/call-your-api-using-the-authorization-code-flow-with-pkce

التطبيق يستخدم بالفعل package name التالي:
- Android Package: `com.salattime.aicouncil`
- Callback scheme: `https` (Android App Links، وليس custom URL scheme).
- Allowed Callback URL (استبدل اسم النطاق بنطاق Tenant الفعلي): `https://TENANT_DOMAIN/android/com.salattime.aicouncil/callback`

أضف هذا العنوان حرفيًا بعد إنشاء Tenant، مع استبدال `TENANT_DOMAIN` فقط، في **Applications → AI Council Native → Settings → Allowed Callback URLs**. لا تضف Client Secret. ويجب أن يبقى Signing Algorithm للـ API هو RS256 حتى يطابق تحقق Worker.

SDK المضمّن في Android هو `com.auth0.android:auth0:3.21.3`، لأنه يحافظ على `minSdkVersion 24` الحالي. لم نرفع الحد الأدنى إلى API 26 من أجل SDK v4. يستخدم التطبيق HTTPS App Link الذي يضيفه Auth0 Android SDK إلى Manifest؛ لا نستخدم custom scheme قابلًا لاعتراض تطبيق آخر.

**المهم بخصوص التجديد:** لم نطلب `offline_access` عمدًا، لذلك لا نطلب إلا نطاق `openid` لتقليل بيانات الملف الشخصي. ولا يتم إصدار أو تخزين refresh token؛ وإذا أعاد Auth0 أي refresh token رغم عدم طلبه، يرفض التطبيق حفظ بيانات الاعتماد. يستخدم التطبيق `SecureCredentialsManager` مع Android Keystore لتخزين بيانات الاعتماد المشفرة محليًا، ويطلب access token لا تقل صلاحيته المتبقية عن 120 ثانية. عند انتهاء الرمز أو اقتراب انتهائه، يجب تسجيل الدخول مجددًا يدويًا. لا يوجد تجديد صامت أو حفظ لرمز الدخول داخل localStorage/sessionStorage. زر تسجيل الخروج يمسح بيانات الاعتماد المحلية المشفرة، لكنه لا يدّعي إنهاء جلسة المتصفح لدى Auth0.

**إعداد البناء (Repository Variables، وليست Secrets):** بعد إنشاء Native Application وAPI والتأكد من إعداد callback أعلاه، يمكن وضع القيم العامة التالية في GitHub Settings → Secrets and variables → Actions → Variables:
- `AUTH0_ENABLED=true`
- `AUTH0_DOMAIN=TENANT_DOMAIN` (hostname فقط، مثل `tenant.eu.auth0.com`، من دون `https://` أو مسارات).
- `AUTH0_CLIENT_ID=...` (Client ID عام من لوحة Auth0، ليس Client Secret).
- `AUTH0_AUDIENCE=https://ai-council-api.example`

لا تفعّل هذه المتغيرات قبل إعداد Auth0 Native Application وAllowed Callback URL. إذا بقيت غير موجودة، ينتج البناء نسخة Auth0 مغلقة افتراضيًا، وتظل أزرار الدخول وبدء المجلس معطلة. لا تضف `AUTH0_CLIENT_SECRET` إطلاقًا.

مراجع SDK وتسجيل الدخول:
- https://github.com/auth0/Auth0.Android/tree/3.21.3
- https://github.com/auth0/Auth0.Android/blob/3.21.3/README.md
- https://auth0.com/docs/get-started/authentication-and-authorization-flow/authorization-code-flow-with-pkce

### 4. قيم الخادم — لا تنشرها في المستودع

من لوحة Auth0 انسخ نطاق Tenant الافتراضي. يجب أن تكون قيم الخادم على النحو التالي:

- `OIDC_ISSUER`: رابط issuer كما يظهر في مطالبة `iss`، عادةً `https://TENANT.REGION.auth0.com/` مع الشرطة المائلة النهائية.
- `OIDC_AUDIENCE`: `https://ai-council-api.example`
- `OIDC_JWKS_URL`: `https://TENANT.REGION.auth0.com/.well-known/jwks.json`
- `OIDC_ALLOWED_SUBJECTS`: معرّف مستخدم المالك الدقيق من مطالبة `sub`/حقل User ID في Auth0، مثل قيمة على هيئة `auth0|...`. **لا تستخدم البريد الإلكتروني بدلًا منه ولا تخمّن هذه القيمة.**
- `OIDC_ALLOWED_CLIENT_IDS`: قيمة **Client ID** الخاصة بتطبيق Native الذي أنشأته في الخطوة 3. يقارن الخادم هذه القيمة بمطالبة `azp` في ملف Auth0 الافتراضي، أو `client_id` عند اختيار ملف RFC 9068. لا تترك القائمة فارغة ولا تسمح بمعرّف تطبيق آخر.

يجب أن يتطابق نطاق JWKS مع أصل Issuer؛ يتحقق الكود من ذلك. لا تستخدم نطاقًا مخصصًا.

ضع هذه القيم كـ Worker variables في لوحة Cloudflare عند مرحلة إعداد الربط فقط. هي ليست مفاتيح سرية بحد ذاتها، لكن لا نضع معرف المستخدم الخاص أو القيم الفعلية في Git. لا تضف أي client secret أو refresh token أو provider API key.

### 5. ما الذي يجب أن يرسله التطبيق؟

يستخدم عميل الهاتف Auth0 Native SDK أو مكتبة OAuth/OIDC موثوقة لتنفيذ Authorization Code + PKCE (S256). يطلب:

- `audience=https://ai-council-api.example`
- `scope=openid` (يمكن تقليصها لاحقًا)
- Authorization Code مع PKCE، دون Client Secret.

ثم يرسل Access Token في ترويسة:
`Authorization: Bearer <access_token>`

لا يرسل ID Token إلى API مكان Access Token. يجب التحقق من أن Access Token هو JWT للجمهور الصحيح، وليس opaque token؛ إدخال audience مطلوب للحصول على رمز موجه إلى الـ API.

### 6. بوابة التفعيل

لا تُفعّل الخدمة بعد إنشاء الحساب فقط. يلزم أولًا:

1. التأكد أن لوحة الحساب ما زالت تعرض Free وأنه لا توجد بطاقة أو ترقية.
2. استخراج issuer وJWKS وAPI audience وUser ID المصرح به.
3. إعداد المتغيرات على Worker تجريبي فقط بعد التحقق من خطة Cloudflare Free.
4. اختبار تسجيل دخول PKCE من تطبيق تجريبي، ثم اختبار رمز صحيح ورمز من مستخدم غير مصرح به ورمز منتهي.
5. التأكد من رفض أي `sub` خارج قائمة المالك، وأي `azp/client_id` خارج قائمة Client IDs المصرح بها.
6. إبقاء جميع Provider Adapters معطلة؛ لا يختبر هذا المسار أي نموذج أو API مدفوع.

## قيود وقرارات معلقة

- هذا دليل إعداد فقط؛ لم يُنشأ Auth0 Tenant ولا Application ولا API.
- توجد في فرع P2 إضافة Capacitor محلية `CouncilAuth` ومولّد إعداد افتراضي معطّل، لكن لا يوجد Tenant أو Client ID حقيقي ولا APK مبني أو callback scheme منشور فعليًا.
- لا يوجد Worker منشور أو مرتبط بـ D1.
- لا يوجد refresh/session store في Worker؛ التحقق الحالي stateless من Access Token قصير العمر.
- يجب تأكيد صلاحية الخطة والحدود من لوحة الحساب مباشرة قبل الاستخدام.
- إذا طلب Auth0 بطاقة لأي خطوة لازمة للمجلس، أو ظهرت ترقية، فتوقف ولا تكمل تلك الخطوة.
