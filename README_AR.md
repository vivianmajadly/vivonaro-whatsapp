# خدمة الواتساب المركزية – VivonaroTech

هاي خدمة وحدة بتخدم كل التطبيقات (Swimivo، Yalla Coach، المتاجر…).
كل زبون بربط **رقمه هو** بكبسة زر، والرسايل بتطلع **باسمه هو** مش باسم VivonaroTech.

## كيف بتشتغل

1. التطبيق (مثلاً Swimivo) بيطلب من الخدمة "رابط ربط" للزبون (المدرب).
2. الزبون بفتح الرابط، بيكبس "ربط واتساب"، بفوت على فيسبوك وبيختار رقمه.
   - **رقم شغّال على WhatsApp Business بالتلفون** (Coexistence): بضل يستعمل التطبيق بالتلفون عادي.
   - **رقم جديد** (Cloud): رقم ما عليه واتساب.
3. من هون وطالع التطبيق ببعت تذكيرات من رقم الزبون، وردود الناس بتوصل للتطبيق.
4. إذا حدا كتب سؤال، المساعد الذكي بجاوب جواب قصير، أو بيقول "وصلت رسالتك لـ… وبرد عليك قريب".
   - بجاوب بس لناس التطبيق بيعرفهم (مثلاً أهل المتدربين).
   - إذا صاحب المصلحة كتب بنفسه من التلفون، المساعد بسكت بهاي المحادثة 12 ساعة.
   - مش أكتر من 4 رسايل أوتوماتيك بالساعة لكل محادثة.

**الدفع لميتا:** كل زبون بحط بطاقته بحساب الواتساب تبعه. إنتِ بتاخدي منه اشتراك شهري على الخدمة.

## الإعداد (مرة وحدة)

### 1. ميتا
- Business Portfolio منفصل على اسم العوسيك بالظبط، وتوثيقه (Business Verification).
- تطبيق جديد على developers.facebook.com من نوع Business، مع WhatsApp.
- بالتطبيق: Facebook Login for Business → Configurations → إعداد جديد من نوع **WhatsApp Embedded Signup**. الرقم اللي بطلع هو `META_CONFIG_ID`.
- الـ Webhook: العنوان `https://<عنوان الخدمة>/webhook`، والـ Verify token نفس قيمة `WEBHOOK_VERIFY_TOKEN`.
  اشتركي بالحقول: `messages`، `smb_message_echoes`، `account_update`، `message_template_status_update`.
- بعدين بتقدّمي على **Tech Provider** (App Review لـ `whatsapp_business_management` و `whatsapp_business_messaging`).

### 2. Render
Web Service جديد من هاد الـ repo:
- Build: `npm install` — Start: `npm start`

متغيرات (Environment) – **بتنحط بـ Render بس، مش بالشات:**

| الاسم | شو هو |
|---|---|
| `MONGODB_URI` | قاعدة بيانات (ممكن نفس الـ cluster، بس database اسمها غير) |
| `PUBLIC_URL` | عنوان الخدمة، مثلاً `https://vivonaro-whatsapp.onrender.com` |
| `META_APP_ID` | App ID من ميتا |
| `META_APP_SECRET` | App Secret من ميتا |
| `META_CONFIG_ID` | رقم إعداد الـ Embedded Signup |
| `WEBHOOK_VERIFY_TOKEN` | كلمة عشوائية إنتِ بتختاريها |
| `TOKEN_ENCRYPTION_KEY` | 64 حرف hex. بتطلعيها بـ: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` — **إذا ضاعت، كل الزباين لازم يربطوا من جديد** |
| `AI_REPLIES_ENABLED` | `true` لتشغيل الرد الذكي |
| `OPENAI_API_KEY` | مفتاح OpenAI (للرد الذكي) |
| `OPENAI_MODEL` | اختياري |
| `SENTRY_DSN` | اختياري: أخطاء السيرفر وسرعته بـ Sentry (مشروع `vivonaro-whatsapp`)، بدون رسائل أو أرقام الزباين |
| `ALERT_PHONE` | رقم موبايلك: هون بتوصلك تنبيهات كل الأنظمة على الواتساب |

### 3. تسجيل تطبيق (مثلاً Swimivo)
من الـ Shell تبع Render:
```
npm run create-app -- --slug swimivo --name Swimivo \
  --events-url https://<swimivo>/api/whatsapp/events \
  --context-url https://<swimivo>/api/whatsapp/context
```
بطبع مرة وحدة `VIVONARO_WA_API_KEY` و `VIVONARO_WA_EVENTS_SECRET` — انسخيهم **مباشرة لمتغيرات Swimivo بـ Render**.
(`--rotate` بيطلع مفاتيح جديدة إذا ضاعوا.)

### 4. رقم الشركة (للتنبيهات)
من الـ Shell تبع Render:
```
npm run connect-company
```
بيطبع رابط، فتحيه واربطي رقم واتساب الشركة. قالب التنبيه `system_alert` بينعمل لحاله وميتا بتراجعه.

### 5. قوالب الرسايل
رسالة أولى (تذكير) لازم تكون Template موافَق عليه **بحساب الواتساب تبع كل زبون**.
**ما بدك تعمليه بإيدك:** التطبيق بيبعت قوالبه مرة وحدة (`PUT /v1/templates`)، والخدمة بتعملهم لحالها بحساب كل زبون أول ما يربط، وبتخبّر التطبيق لما ميتا توافق أو ترفض (`template.status`).
مثال `session_reminder` (Utility، عربي):
> مرحبا {{1}}، تذكير بحصّتك يوم {{2}} الساعة {{3}}.

### 6. نسخ احتياطية (كل ليلة)
- بـ Atlas: مستخدم **للقراءة بس** (`readAnyDatabase`) لقاعدة بيانات الخدمة.
- بـ GitHub، بهاد الـ repo: Settings → Secrets → Actions، ضيفي:
  - `BACKUP_MONGODB_URI`: عنوان القاعدة بهاد المستخدم.
  - `BACKUP_KEY`: 64 حرف hex، بتطلعيها بنفس أمر `TOKEN_ENCRYPTION_KEY`. احفظيها برّا الجهاز: بدونها ما في استرجاع.
- النسخة مشفّرة، بتنفحص بعد ما تنعمل، وبتضل 30 يوم.
- استرجاع (بس لقاعدة فاضية): `RESTORE_MONGODB_URI=… BACKUP_KEY=… npm run restore -- <الملف>`.

## الـ API للتطبيقات (مختصر)
كل طلب مع `Authorization: Bearer vwa_…`

| طلب | شو بعمل |
|---|---|
| `PUT /v1/tenants/:id` | إنشاء/تحديث زبون `{name, description, language, aiReplies, enabled}` |
| `GET /v1/tenants/:id` | حالة الزبون (مربوط؟ الرقم؟) |
| `POST /v1/tenants/:id/connect-link` | رابط ربط صالح 30 دقيقة |
| `POST /v1/tenants/:id/messages` | `{to, template:{name, language, params}}` أو `{to, text}` + `reference` |
| `GET /v1/tenants/:id/messages` | آخر الرسايل |
| `PUT /v1/templates` | القوالب اللي التطبيق بحاجتها `{templates:[{name, language, category, body, example}]}` |
| `GET /v1/tenants/:id/templates` | حالة القوالب عند الزبون (APPROVED / PENDING / REJECTED) |
| `POST /v1/alerts` | تنبيه لموبايلك من رقم الشركة `{text}` |

الخدمة بتبعت للتطبيق على `events-url` (موقّع بـ `X-Vivonaro-Signature`):
`message.received`، `message.status`، `message.owner_reply`، `tenant.connected`، `tenant.disconnected`، `template.status`.
وبتسأل `context-url` قبل الرد الذكي: `{tenant, contact}` ← `{known, name, facts}`.

## فحص
```
npm test
```
الفحوصات بتستعمل ميتا وOpenAI مزيّفين. الربط الحقيقي مع ميتا بنفحصه لما يكون تطبيق ميتا جاهز.
