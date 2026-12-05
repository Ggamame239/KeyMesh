# SmartLocker

SmartLocker เป็นระบบตู้ล็อกเกอร์อัจฉริยะที่สร้างด้วย Vite, Node.js, Express, Firebase Authentication และ Cloud Firestore โดยมีฟีเจอร์หลักคือ:

- ลงทะเบียนผู้ใช้งานด้วย Email/Password
- ยืนยัน RFID หลังสมัครเพื่อผูกบัตรกับบัญชี
- รีเซ็ตรหัสผ่านด้วยการสแกนบัตร RFID
- ควบคุมสถานะล็อกเกอร์ผ่านแดชบอร์ด
- บันทึกกิจกรรมและสถานะล็อกเกอร์ลง Firebase

## โครงสร้างโปรเจค

- `server.js` - เซิร์ฟเวอร์หลัก ใช้ Express ให้บริการ API และเชื่อมต่อ Firebase พร้อมฝัง Vite dev server ในโหมดพัฒนา
- `vite.config.js` - ตั้งค่า Vite สำหรับพัฒนาและ build หน้าเว็บ
- `dist/` - ไฟล์หน้าเว็บที่ Vite build สำหรับใช้งานจริง (สร้างด้วย `npm run build`)
- `public/` - หน้าเว็บและไฟล์ต้นทางของ Vite
  - `register.html` - หน้าสมัครสมาชิก
  - `dashboard.html` - แดชบอร์ดผู้ใช้
  - `rfid-enroll.html` - หน้าแจ้งรอการแตะ RFID หลังสมัครหรือรีเซ็ตรหัสผ่าน
  - `forgot-password.html` / `forgot-password-wait.html` / `reset-password.html` - หน้ารีเซ็ตรหัสผ่าน
- `public/src/` - Firebase Web SDK, Analytics และสคริปต์หน้า Login/Register
- `.env.local` - Firebase Web config สำหรับ Vite (ไม่ควร commit)
- `.env` - Firebase Admin Service Account และคีย์ฝั่งเซิร์ฟเวอร์สำหรับ Cloud Firestore
- `package.json` - ขึ้นระบบ Node.js และ dependencies

## การตั้งค่า

ต้องติดตั้ง Node.js เวอร์ชัน 18 ขึ้นไป (มี `npm` มาพร้อมกัน)

1. สร้าง Firebase project ใหม่
2. เปิดใช้งาน **Authentication > Email/Password**
3. สร้างฐานข้อมูลที่ **Firestore Database** ใน Firebase Console โดยใช้โหมด production/กฎที่ไม่เปิดให้อ่านเขียนสาธารณะ (Admin SDK ฝั่งเซิร์ฟเวอร์ไม่ขึ้นกับ Firestore Rules)
4. คัดลอก `.env.example` เป็น `.env` แล้วกำหนด Service Account, Project ID, Web API Key และ Device API Key ให้ตรงกับ Firebase project
5. Firebase Web config จาก Firebase Console อยู่ใน `.env.local`; หากเป็นอีกโปรเจกต์ให้แทนค่า `VITE_FIREBASE_*` ในไฟล์นี้
6. สร้างเอกสารล็อกเกอร์ `lockers/1`, `lockers/2`, `lockers/3` ใน Firestore (อย่างน้อยให้มี `state: "locked"`; ไม่ต้องกำหนด `ownerUid` ก่อน ระบบจะจัดสรรเมื่อยืนยัน RFID)
7. ติดตั้งแพ็กเกจ:

```bash
npm install
```

8. เริ่มโหมดพัฒนา (Vite และ Express ใช้พอร์ตเดียวกัน):

```bash
npm run dev
```

9. เปิดเว็บที่:

```text
http://localhost:3000
https://smartlockermanager.up.railway.app
```

สำหรับ build และรัน production:

```bash
npm run build
npm start
```

กำหนด `NODE_ENV=production` ใน production เพื่อให้ Express ให้บริการไฟล์จาก `dist/`; กำหนดตัวแปร `VITE_FIREBASE_*` ใน environment ตอน build และตัวแปร `FIREBASE_*` ฝั่งเซิร์ฟเวอร์ตอนรัน Cloud Firestore ใช้ฐานข้อมูลเริ่มต้นของโปรเจกต์ จึงไม่ต้องตั้ง `FIREBASE_DATABASE_URL`

### Deploy บน Vercel

Vercel ให้บริการหน้าเว็บจาก `dist/` และเรียก Express API ผ่าน Vercel Function ที่ `api/[...path].js` ตั้ง Build Command เป็น `npm run build` และ Output Directory เป็น `dist` หาก Vercel ตรวจค่าอัตโนมัติไม่พบ

กำหนด environment variables ใน Vercel Project Settings ก่อน deploy:

- ฝั่งเซิร์ฟเวอร์: `FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`, `FIREBASE_WEB_API_KEY`, `DEVICE_API_KEY`
- ฝั่งเว็บ: ตัวแปร `VITE_FIREBASE_*` ตามที่ระบุใน `.env.example`

หลังเพิ่มหรือแก้ environment variables ให้ deploy ใหม่ เพื่อให้ค่าฝั่ง `VITE_FIREBASE_*` ถูกนำไปใช้ตอน build

บน PowerShell หากคำสั่ง `npm` ไม่อยู่ใน PATH ให้ใช้ `npm.cmd run dev`

## ตัวแปรใน `.env`

ต้องมีค่าเหล่านี้:

- `PORT` - พอร์ตเซิร์ฟเวอร์
- `FIREBASE_PROJECT_ID`
- `FIREBASE_WEB_API_KEY`
- `FIREBASE_CLIENT_EMAIL`
- `FIREBASE_PRIVATE_KEY`
- `DEVICE_API_KEY` - ใช้สำหรับตรวจสอบคำขอจากอุปกรณ์ RFID และเข้าสู่ระบบเจ้าของระบบ; ไม่มีค่าเริ่มต้น ต้องกำหนดเองใน environment
- `VITE_FIREBASE_*` - Firebase Web config ที่ Vite ฝังไว้ในหน้าเว็บ; เป็นค่าฝั่ง client ไม่ใช่ Service Account secret

> หมายเหตุ: หากเก็บ `FIREBASE_PRIVATE_KEY` ใน `.env` โดยมี `\n` ให้แน่ใจว่าโค้ดแปลง escape sequence กลับเป็น newline จริงก่อนใช้งาน

## กระบวนการหลักของระบบ

### 1. สมัครสมาชิก

- ผู้ใช้กรอกข้อมูลใน `register.html`; Firebase Web SDK สร้างบัญชีใน Firebase Auth
- Backend ตรวจ ID token แล้วสร้างโปรไฟล์, username index และคิวรอ RFID
- ผู้ใช้จะอยู่ในสถานะ `pending` จนกว่าจะยืนยันบัตร RFID

### 2. ยืนยันบัตร RFID

- หลังสมัคร ผู้ใช้เห็นหน้ารอแตะบัตร RFID (`rfid-enroll.html`)
- อุปกรณ์ RFID/ESP32 ส่ง `cardUid` มายัง API `POST /api/rfid/scan`
- เซิร์ฟเวอร์จะเชื่อมต่อกับ Firebase เพื่ออัปเดตสถานะบัญชี

### 3. รีเซ็ตรหัสผ่าน

- ผู้ใช้ขอรีเซ็ตรหัสผ่านจาก `forgot-password.html`
- ระบบสร้างคำขอรีเซ็ตและถ้ายังไม่ข้าม RFID จะรอจนกว่าจะสแกนบัตร
- เมื่อยืนยันสำเร็จ ผู้ใช้ไปยัง `reset-password.html`

## ฐานข้อมูลหลัก

- `users/{uid}` - เอกสารโปรไฟล์ผู้ใช้, สถานะ RFID และ username
- `usernames/{key}` - เอกสารดัชนี username ไปยัง uid
- `lockers/{lockerId}` - เอกสารสถานะล็อกเกอร์และเจ้าของ
- `passwordResetRequests/{requestId}` - เอกสารคำขอรีเซ็ตรหัสผ่าน
- `passwordResetQueue/{uid}` - เอกสารคิว RFID สำหรับรีเซ็ตรหัสผ่าน
- `rfidCards/{cardUid}` - เอกสารจับคู่บัตร RFID กับ uid
- `rfidEnrollmentQueue/{uid}` - เอกสารคิวรอยืนยันบัตรหลังสมัคร
- `settings/server` - เอกสารตั้งค่าอุปกรณ์ เช่น `deviceApiKey`
- `events/{eventId}` - เอกสารประวัติการสั่งงานล็อกเกอร์

## ข้อมูลเพิ่มเติม

ข้อมูลทั้งหมดของแอปเก็บใน Cloud Firestore ผ่าน Firebase Admin SDK ฝั่งเซิร์ฟเวอร์ อุปกรณ์ ESP32 ควรส่ง UID บัตรไปที่ `POST /api/rfid/scan` พร้อม header `x-device-key`; ไม่ต้องเชื่อมต่อ Firestore โดยตรง
