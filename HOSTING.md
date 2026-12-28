# تشغيل «حاضر» على خادم الجامعة

هذا الدليل لقسم الحاسبات أو مركز الإنترنت في الكلية. بعد تنفيذه تبقى أسماء الطلبة وسجلات الحضور على خادم الجامعة وحده، ولا تتصل الصفحات بأي خادم خارجي.

## أي طريقة نختار؟

| الطريقة | لمن | أين البيانات | ما تحتاجه |
|---|---|---|---|
| الموقع الحالي (GitHub Pages مع Supabase) | أستاذ واحد، أو تجربة | خارج الجامعة | لا شيء |
| **(أ) خادم القسم أو الكلية** | قسم أو كلية | خادم الكلية | جهاز لينكس واحد |
| **(ب) خادم الجامعة** | عدة كليات | خادم الجامعة | لينكس وPostgreSQL |
| خادم القاعة (`Start-Hadir.bat`) | قاعة بلا إنترنت | حاسوب الأستاذ | حاسوب ويندوز، انظر [README](README.md) |

الصفحات واحدة في كل الطرق، ويمكن الانتقال من طريقة إلى أخرى (القسم 4).

**سعة الطريقة (أ):** قسناها على جهاز بأربعة أنوية كان يشغّل الهواتف الوهمية أيضاً. 40 محاضرة في وقت واحد، يمسح فيها 2000 طالب الرمز خلال 20 ثانية: سُجّلوا كلهم بلا أي فشل. نصفهم وصله الجواب خلال 0.7 ثانية، وآخرهم بعد 1.8 ثانية.

---

## 1) ما يجب تجهيزه

- جهاز أو جهاز افتراضي بنظام Ubuntu 22.04 أو أحدث (أو أي لينكس فيه systemd وPython 3.7 أو أحدث): نواتان وذاكرة 2 غيغابايت تكفي للطريقة (أ).
- **اسم في نطاق الجامعة**، مثل `attendance.example.edu.iq`، يشير إلى هذا الجهاز.
- **شهادة HTTPS لهذا الاسم.** من دونها لا تسمح الهواتف بالكاميرا داخل الصفحة، ولا تعمل الصفحة بدون إنترنت.
- في جدار الحماية: المنفذان 443 و80 فقط. المنفذ 7676 يبقى داخل الجهاز.

اكتب اسمكم مرة واحدة في هذا الأمر، ونفّذ بقية الأوامر في النافذة نفسها:

```bash
NAME=attendance.example.edu.iq
```

## 2) الطريقة (أ): خادم القسم أو الكلية

ملف بايثون واحد بلا أي مكتبات إضافية، وقاعدة بياناته ملف واحد.

**تنزيل النظام وتشغيله:**

```bash
sudo git clone --depth 1 https://github.com/idontnowate/hadir /opt/hadir
```

```bash
sudo cp /opt/hadir/hosting/hadir.service /etc/systemd/system/
```

```bash
sudo systemctl enable --now hadir
```

للتأكد. يجب أن يظهر رقم الإصدار:

```bash
curl http://127.0.0.1:7676/api/info
```

**HTTPS بواسطة Caddy (الأسهل):** يحصل على الشهادة ويجددها وحده، بشرط أن يكون الجهاز مفتوحاً للإنترنت على 80 و443.

```bash
sudo apt install -y caddy
```

```bash
sudo cp /opt/hadir/hosting/Caddyfile /etc/caddy/Caddyfile
```

```bash
sudo sed -i "s/attendance.example.edu.iq/$NAME/g" /etc/caddy/Caddyfile
```

```bash
sudo systemctl reload caddy
```

إذا كان الجهاز داخل شبكة الجامعة فقط، فأضف شهادة الجامعة داخل القوسين في `/etc/caddy/Caddyfile`:

```
tls /etc/ssl/hadir/fullchain.pem /etc/ssl/hadir/privkey.pem
```

**أو بواسطة nginx:** ضع الشهادة في `/etc/ssl/hadir/`، ثم:

```bash
sudo cp /opt/hadir/hosting/nginx.conf /etc/nginx/conf.d/hadir.conf
```

```bash
sudo sed -i "s/attendance.example.edu.iq/$NAME/g" /etc/nginx/conf.d/hadir.conf
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

بعدها تكون صفحة الأستاذ على `https://الاسم/`، وصفحة الطالب على `https://الاسم/s/`.

**نسخة احتياطية كل ليلة،** والخادم يعمل. تبقى نسخ آخر سبعة أيام:

```bash
sudo install -d -m 700 /var/backups/hadir
```

```bash
echo '15 2 * * * root python3 /opt/hadir/local/server.py --data /var/lib/hadir --backup /var/backups/hadir/$(date +\%u).db' | sudo tee /etc/cron.d/hadir
```

لا تنسخ الملف `hadir.db` وحده بأمر نسخ عادي أثناء العمل: آخر التسجيلات تكون في ملف مجاور له. وانقل نسخة إلى جهاز آخر كل فترة.

**استرجاع نسخة** (هنا نسخة يوم الأربعاء، رقمه 3):

```bash
sudo systemctl stop hadir
```

```bash
sudo cp /var/backups/hadir/3.db /var/lib/hadir/hadir.db && sudo rm -f /var/lib/hadir/hadir.db-wal /var/lib/hadir/hadir.db-shm
```

```bash
sudo systemctl start hadir
```

على جهاز جديد شغّل الخدمة مرة واحدة أولاً لتُنشئ مجلدها، ثم استرجع النسخة.

**التحديث:**

```bash
sudo git -C /opt/hadir pull --ff-only && sudo systemctl restart hadir
```

تظهر للمستخدمين رسالة «تحديث الآن» في المرة التالية التي يفتحون فيها الصفحة. اختر وقتاً بلا محاضرات.

**المتابعة:** `systemctl status hadir` و`journalctl -u hadir`. وللمراقبة الآلية افتح `https://الاسم/api/info` كل دقيقة.

## 3) الطريقة (ب): خادم الجامعة مع PostgreSQL

للجامعة التي فيها عدة كليات، أو التي عندها فريق يدير PostgreSQL أصلاً. جُرّبت مع PostgreSQL 16 وPostgREST 12.2.

نزّل النظام في `/opt/hadir` كما في القسم 2، وضع برنامج [PostgREST](https://github.com/PostgREST/postgrest/releases) في `/usr/local/bin/postgrest`. ثم نفّذ هذه الأوامر معاً في نافذة واحدة، فهي تصنع كلمة مرور عشوائية وتضعها في مكانها:

```bash
P=$(openssl rand -hex 24)
sudo -u postgres createdb hadir
cat /opt/hadir/hosting/postgres-prepare.sql /opt/hadir/supabase/hadir.sql | sudo -u postgres psql -q -d hadir -v ON_ERROR_STOP=1 -v password="$P"
sudo install -d -m 700 /etc/hadir
sed "s/CHANGE-ME/$P/" /opt/hadir/hosting/postgrest.conf | sudo install -m 600 /dev/stdin /etc/hadir/postgrest.conf
sudo cp /opt/hadir/hosting/postgrest.service /etc/systemd/system/
sudo systemctl enable --now postgrest
```

ثم خادم الويب، والشهادة في `/etc/ssl/hadir/`:

```bash
sudo cp /opt/hadir/hosting/nginx-postgres.conf /etc/nginx/conf.d/hadir.conf
```

```bash
sudo sed -i "s/attendance.example.edu.iq/$NAME/g" /etc/nginx/conf.d/hadir.conf
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

**النسخ الاحتياطي:** `pg_dump` كأي قاعدة عندكم.

**التحديث:** ملف `hadir.sql` يُشغَّل من جديد فوق القاعدة نفسها ولا يمس البيانات. والأمر الأخير يعطي الصفحات رقم نسخة جديداً لتصل التحديثات إلى الأجهزة:

```bash
cd /opt/hadir && sudo git checkout -q -- site/version.js && sudo git pull --ff-only
cat supabase/hadir.sql | sudo -u postgres psql -q -d hadir -v ON_ERROR_STOP=1
echo "self.HADIR_BUILD = '$(sudo git rev-parse --short=10 HEAD)';" | sudo tee site/version.js
```

## 4) نقل البيانات من الموقع الحالي

كل أستاذ ينقل بياناته بنفسه في دقيقة:

1. في الموقع القديم: **الإعدادات ← البيانات ← حفظ نسخة احتياطية**.
2. في موقع الجامعة: ينشئ حساباً جديداً، ثم من الصفحة نفسها **استعادة من نسخة**.

تنتقل الشعب والطلاب والمحاضرات والحضور، وتبقى رموز الطلاب الشخصية كما هي. يدخل كل طالب مرة واحدة برمزه في الموقع الجديد.

## 5) الحسابات والصلاحيات

- **الأستاذ** ينشئ حسابه من الصفحة. الحساب الجديد فارغ ولا يرى أي بيانات لغيره. ويمكن أن تقيّد إنشاء الحسابات بكلمة تعطيها لأساتذتكم فقط، كما في الجدول أدناه.
- **القسم** ينشئه رئيس القسم من صفحة «القسم»، ويعطي أساتذته رمز القسم. لا يدخل أحد القسم قبل أن يوافق رئيسه.
- **الطالب** لا ينشئ حساباً: يدخل برقمه الامتحاني والرمز الشخصي الذي سلّمه له أستاذه.
- لا يوجد حساب مدير يرى كل شيء. من يدير الجهاز يستطيع فتح ملف القاعدة، فليكن الوصول إليه محدوداً كأي خادم فيه بيانات الطلبة.

**أوامر الإدارة** تعمل والخادم يعمل. في الطريقة (أ) تُكتب بعد `sudo python3 /opt/hadir/local/server.py --data /var/lib/hadir`، وفي الطريقة (ب) تُكتب في `psql`، وعلى Supabase في SQL Editor:

| المطلوب | الطريقة (أ) | الطريقة (ب) وSupabase |
|---|---|---|
| لا يُنشأ حساب إلا لمن يعرف كلمة التسجيل | `--registration "كلمة تختارها"` | `select hadir__registration('كلمة تختارها');` |
| يعود إنشاء الحسابات مفتوحاً | `--registration ""` | `select hadir__registration(null);` |
| أستاذ نسي كلمة المرور وأضاع مفتاحه | `--new-key ali` | `select hadir__new_key('ali');` |
| قائمة الحسابات | `--accounts` | `select username, display_name, subject, created_at from hadir_accounts;` |

اختر كلمة تسجيل طويلة فيها حروف وأرقام. تغييرها لا يمس الحسابات الموجودة.

## 6) حدود المحاولات

تمنع هذه الحدود تخمين كلمات المرور والرموز. عنوان الشبكة الواحد قد يكون حرماً جامعياً كاملاً، لذلك جُعلت حدوده واسعة:

| العملية | الحد |
|---|---|
| كلمة مرور أستاذ | 8 محاولات خاطئة من عنوان واحد، ثم يُغلق الحساب أمام هذا العنوان وحده 10 دقائق. و60 محاولة من كل العناوين تغلقه أمام الجميع |
| كلمة المرور المطلوبة قبل حذف الحساب أو تغييرها | 20 محاولة كل 10 دقائق |
| رمز طالب | 10 محاولات خاطئة للرقم الامتحاني الواحد كل 15 دقيقة، و200 من عنوان واحد كل 10 دقائق |
| دخول الطلاب | 3000 من عنوان واحد كل 10 دقائق |
| دخول الأساتذة | 300 من عنوان واحد كل 10 دقائق |
| إنشاء حسابات الأساتذة | 100 من عنوان واحد كل ساعة |
| ما يحفظه حساب واحد | 32 ميغابايت، أي حضور سنوات عديدة |

يعتمد هذا على أن خادم الويب يرسل عنوان الزائر الحقيقي. الملفات الجاهزة تفعل ذلك، فإذا كان أمامها موازن أحمال آخر فاضبطه ليمرر `X-Forwarded-For`.

## 7) ما الذي يُحفظ

- **الأستاذ:** الاسم والمادة واسم المستخدم. كلمة المرور لا تُحفظ، بل بصمة لها لا تُعكس (bcrypt أو PBKDF2).
- **الطالب:** الاسم والرقم الامتحاني والرمز الشخصي، ورقم الهاتف إن كان في قائمة العمادة، وحضوره.
- **هاتف الطالب:** بصمة لرقم عشوائي تصنعه الصفحة. لا يصل إلى الخادم رقم الجهاز ولا الموقع الجغرافي ولا أي صورة: الكاميرا تقرأ الرمز داخل الهاتف فقط.
- عمليات المسح نفسها تُحذف بعد ثلاثة أيام من معالجتها، ويبقى الحضور في سجل الأستاذ.
