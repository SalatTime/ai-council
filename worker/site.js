const NOT_FOUND_BODY = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>الصفحة غير موجودة | AI Council</title>
</head>
<body>
  <main>
    <h1>الصفحة غير موجودة</h1>
    <p>هذا موقع ثابت ولا يقدم مسارات API.</p>
    <p><a href="/">العودة إلى الصفحة الرئيسية</a></p>
  </main>
</body>
</html>`;

export default {
  async fetch() {
    return new Response(NOT_FOUND_BODY, {
      status: 404,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      },
    });
  },
};
