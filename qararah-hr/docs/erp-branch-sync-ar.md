# مزامنة تقارير ERPNext إلى Google Drive

من صفحة **قرارة 365 ← مزامنة الفروع** يختار Belga شهراً، ثم يزامن فرعاً واحداً أو الفروع المهيأة بالتتابع. تظل مفاتيح ERPNext ومفتاح حساب Google على الخادم فقط.

## البيانات المحفوظة

تحفظ الشاشة سبعة أنواع: تحليل المبيعات حسب الصنف (قيمة وكمية)، تحليل مجموعات الأصناف، رؤوس فواتير البيع المعتمدة، كشف أرصدة العملاء، كشف أرصدة الموردين، رصيد المخزون، والربح الإجمالي. تُحفظ استجابة التقرير كاملة في ملف JSON مضغوط لكل نوع وفرع وشهر. كشف الذمم يبدأ من أول السنة وينتهي عند نهاية الشهر المختار أو اليوم إذا كان الشهر جارياً. رؤوس الفواتير لا تشمل سطور الفاتورة. هذه **نسخ بيانات تقارير** وليست نسخة كاملة من قاعدة ERPNext.

لكل ملف بصمة SHA-256 وحجم وعدد صفوف. بعد الرفع يُنزَّل الملف ويُفك ضغطه للتحقق من سلامته قبل اعتباره ناجحاً. زر «اختبار قراءة النسخة» يعيد هذا الفحص. لا تُحذف النسخ السابقة، ولا تُعدّل بيانات ERPNext.

التقارير الحالية ما زالت تقرأ من ERPNext مباشرة؛ التحويل التلقائي إلى هذه النسخ عند انقطاع الاتصال لم يُفعّل بعد.

## ربط حساب Google الشخصي الظاهر في «ملفاتي»

1. ادخل إلى [Google Cloud Console](https://console.cloud.google.com/) بنفس حساب Google الذي تريد حفظ النسخ فيه، وأنشئ مشروعاً جديداً أو اختر مشروعاً مخصصاً لقرارة.
2. فعّل [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) في المشروع.
3. افتح [Google Auth Platform](https://console.cloud.google.com/auth/overview)، واضبط اسم التطبيق وبريد الدعم ونوع الجمهور **External** إذا كان الحساب Gmail شخصياً. أضف نطاق `https://www.googleapis.com/auth/drive.file` فقط. إذا بقي التطبيق في وضع **Testing**، أضف بريد حساب Google المخصص ضمن **Test users**. لهذا الوضع مدة محدودة لصلاحية رمز التجديد؛ للربط المستمر انقل التطبيق إلى **In production** بعد إكمال إعداداته.
4. في [Clients](https://console.cloud.google.com/auth/clients) أنشئ OAuth Client من نوع **Web application**. في **Authorized redirect URIs** أضف حرفياً: `https://qararah-hr.onrender.com/api/qararah365/google/callback`. انسخ Client ID وClient Secret إلى مدير الأسرار في Render، ولا ترسلهما بالمحادثة.
5. تحديث قاعدة البيانات `supabase/migrations/20261217174703_qararah365_google_drive_oauth.sql` مطبّق بالفعل على مشروع Qararah HR. الجدول محمي من وصول المستخدمين المباشر، ورمز التجديد يُشفّر قبل تخزينه.
6. افتح [إعدادات بيئة خدمة Qararah HR في Render](https://dashboard.render.com/web/srv-dbf1nr1srm7s73bf7f5g/env) وأضف هذه المتغيرات في الخدمة نفسها:

   | المفتاح | القيمة |
   | --- | --- |
   | `GOOGLE_DRIVE_OAUTH_CLIENT_ID` | Client ID من Google Cloud |
   | `GOOGLE_DRIVE_OAUTH_CLIENT_SECRET` | Client Secret من Google Cloud |
   | `GOOGLE_DRIVE_ALLOWED_EMAIL` | البريد الذي تريد حفظ النسخ في My Drive الخاص به |
   | `GOOGLE_DRIVE_OAUTH_REDIRECT_URI` | `https://qararah-hr.onrender.com/api/qararah365/google/callback` |

7. بعد نشر التحديث وتشغيل الخدمة، سجّل دخول HR بحساب Belga وافتح [مزامنة الفروع](https://qararah-hr.onrender.com/qararah365/sync). اضغط «ربط حساب Google»، واختر البريد المحدد ووافق. افحص ظهور البريد في حالة الاتصال، ثم جرّب «اختبار ERPNext» للتعمير ومزامنة نوع واحد لشهر واحد. بعد النجاح اضغط «اختبار القراءة».

ينشئ النظام مجلد `Qararah 365 ERP` داخل «ملفاتي» ويحفظ فيه الملفات الجديدة. نطاق `drive.file` يتيح للتطبيق قراءة الملفات التي أنشأها هو؛ ملفات `qararah365-tameer-...json.gz` التي رُفعت يدوياً من قبل لن تُفهرس تلقائياً في شاشة المزامنة. لا تنقل الملفات القديمة أو تحذفها قبل التحقق من النسخ الجديدة.

## البديل: Shared Drive في Google Workspace

إذا كان لدى الشركة Shared Drive، يمكن استعمال Service Account بوضع `GOOGLE_SERVICE_ACCOUNT_EMAIL` و`GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` و`GOOGLE_DRIVE_ERP_FOLDER_ID` في Render. يجب أن يكون المجلد داخل Shared Drive مع صلاحية إنشاء الملفات لحساب الخدمة. لا يكفي مجلد شخصي تمت مشاركته معه. إذا تم ربط OAuth أيضاً، يفضل النظام حساب Google الشخصي المتصل.

## الحدود والأمان

مجلد النسخ خاص ولا يُشارك برابط عام. لا تضع بيانات OAuth أو مفاتيح ERPNext في GitHub أو المحادثة. الربط مخصص لحساب Belga في HR. أي فرع لا توجد له مفاتيح ERPNext يظهر غير مهيأ ولا يبدأ له نسخ. لا تخزن هذه النسخ قاعدة ERP كاملة، ولا تستخدمها التقارير حالياً بديلاً تلقائياً عند انقطاع ERPNext.
