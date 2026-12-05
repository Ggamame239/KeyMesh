const path = require('path');
const fs = require('fs');
const http = require('http');
// Load browser Firebase settings locally, then server-only credentials from .env.
require('dotenv').config({ path: path.join(__dirname, '.env.local') });
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const admin = require('firebase-admin');

// ตรวจสอบว่าสิ่งที่ต้องมีสำหรับ Firebase ถูกตั้งค่าไว้หรือไม่
const firebaseProjectId = process.env.VITE_FIREBASE_PROJECT_ID || process.env.FIREBASE_PROJECT_ID;
const firebaseWebApiKey = process.env.VITE_FIREBASE_API_KEY || process.env.FIREBASE_WEB_API_KEY;
const required = {
  FIREBASE_PROJECT_ID: firebaseProjectId,
  FIREBASE_CLIENT_EMAIL: process.env.FIREBASE_CLIENT_EMAIL,
  FIREBASE_PRIVATE_KEY: process.env.FIREBASE_PRIVATE_KEY,
  FIREBASE_WEB_API_KEY: firebaseWebApiKey,
};
const missing = Object.entries(required).filter(([, value]) => !value).map(([key]) => key);
if (missing.length) console.warn(`Firebase ยังไม่ถูกตั้งค่า: ${missing.join(', ')}`);

// Initialize Firebase Admin for Authentication and Cloud Firestore.
if (!admin.apps.length && !missing.length) {
  admin.initializeApp({
    credential: admin.credential.cert({
      projectId: firebaseProjectId,
      clientEmail: process.env.FIREBASE_CLIENT_EMAIL,
      privateKey: process.env.FIREBASE_PRIVATE_KEY?.replace(/\\n/g, '\n'),
    }),
  });
}
const db = missing.length ? null : admin.firestore();

const app = express();
app.use(express.json());

const DEVICE_API_KEY = String(process.env.DEVICE_API_KEY || '').trim();
let viteDevServer = null;

// Owner session store (in-memory). For production, replace with persistent store.
const crypto = require('crypto');
const ownerSessions = new Map(); // token -> { username, expiresAt }
const OWNER_SESSION_TTL = 1000 * 60 * 60 * 4; // 4 hours

// Middleware to protect owner APIs
async function ownerAuth(req, res, next) {
  try {
    const token = req.cookies?.ownerSession || req.headers['x-owner-session'] || req.query.session;
    if (!token) return res.status(401).json({ message: 'Owner not authenticated' });
    const s = ownerSessions.get(token);
    if (!s || s.expiresAt < Date.now()) {
      if (s) ownerSessions.delete(token);
      return res.status(401).json({ message: 'Owner session expired' });
    }
    req.owner = { username: s.username };
    // refresh expiry
    s.expiresAt = Date.now() + OWNER_SESSION_TTL;
    ownerSessions.set(token, s);
    next();
  } catch (err) {
    console.error('ownerAuth error', err);
    res.status(500).json({ message: 'Owner auth error' });
  }
}

// expose owner static page at /owner (SPA)
app.get('/owner', (req, res) => {
  const production = process.env.NODE_ENV === 'production';
  const ownerPage = path.join(__dirname, production ? 'dist' : 'public', 'owner.html');

  if (production) return res.sendFile(ownerPage);

  fs.readFile(ownerPage, 'utf8', (error, template) => {
    if (error) {
      console.error('Unable to read owner page', error);
      return res.status(500).send('Unable to load owner page.');
    }
    viteDevServer.transformIndexHtml('/owner.html', template)
      .then((html) => res.type('html').send(html))
      .catch((transformError) => {
        console.error('Unable to transform owner page with Vite', transformError);
        res.status(500).send('Unable to load owner page.');
      });
  });
});

// lightweight middleware to parse cookies (for owner session)
app.use((req, res, next) => {
  const cookie = req.headers.cookie || '';
  req.cookies = Object.fromEntries(cookie.split(';').map(s => s.trim()).filter(Boolean).map(s => { const i = s.indexOf('='); return [s.slice(0, i), decodeURIComponent(s.slice(i + 1))] }));
  next();
});

// ตรวจสอบว่าสามารถใช้งาน Firebase ได้หรือไม่
const configured = () => !missing.length;
const failIfUnconfigured = (res) => {
  if (!configured()) {
    // ถ้ายังไม่ตั้งค่า Firebase ให้ตอบกลับว่าเซิร์ฟเวอร์ยังไม่พร้อม
    res.status(503).json({ message: 'ยังไม่ได้ตั้งค่า Firebase ในไฟล์ .env' });
    return true;
  }
};

// สร้าง key จาก username เพื่อใช้ดัชนีในฐานข้อมูล
const usernameKey = (username) => String(username || '').trim().toLowerCase();
// เวลาในการรอยืนยัน RFID สำหรับการสมัคร และรีเซ็ตรหัสผ่าน
const SIGNUP_TIMEOUT_MS = 60_000;
const PASSWORD_RESET_TIMEOUT_MS = 60_000;
// username พิเศษสำหรับบัญชีที่ไม่ต้องผ่านการยืนยัน RFID
const EXEMPT_PENDING_USERNAME = 'test';

async function getPasswordResetRequest(requestId) {
  if (!requestId || String(requestId).includes('/')) return null;
  const snapshot = await db.collection('passwordResetRequests').doc(String(requestId)).get();
  return snapshot.exists ? snapshot.data() : null;
}

async function createPasswordResetRequest(email) {
  // normalize email เป็นตัวพิมพ์เล็กเพื่อตรวจสอบกับ Firebase Auth
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const user = await admin.auth().getUserByEmail(normalizedEmail);
  const profileSnap = await db.collection('users').doc(user.uid).get();
  const profile = profileSnap.data() || {};

  // บัญชีบางประเภทไม่ต้องรอ RFID เช่น username พิเศษที่ตั้งค่าไว้
  const skipRfid = String(profile.username || '').trim().toLowerCase() === EXEMPT_PENDING_USERNAME;
  const requestRef = db.collection('passwordResetRequests').doc();
  const requestId = requestRef.id;
  const expiresAt = Date.now() + PASSWORD_RESET_TIMEOUT_MS;
  const requestData = {
    uid: user.uid,
    email: normalizedEmail,
    expiresAt,
    status: skipRfid ? 'verified' : 'waiting',
    skipRfid,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };

  const batch = db.batch();
  batch.set(requestRef, requestData);
  if (!skipRfid) {
    batch.set(db.collection('passwordResetQueue').doc(user.uid), {
      requestId,
      requestedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
  return { requestId, expiresAt, skipRfid };
}

async function verifyPasswordResetWithCard(cardUid) {
  // ตรวจสอบว่าบัตร RFID นี้มีในระบบหรือไม่
  const cardRef = db.collection('rfidCards').doc(cardUid);
  const queueRefFor = (uid) => db.collection('passwordResetQueue').doc(uid);

  return db.runTransaction(async (transaction) => {
    const cardSnapshot = await transaction.get(cardRef);
    if (!cardSnapshot.exists) return null;
    const uid = cardSnapshot.data()?.uid;
    if (!uid) return null;

    const queueRef = queueRefFor(uid);
    const queueSnapshot = await transaction.get(queueRef);
    if (!queueSnapshot.exists) return null;

    const { requestId } = queueSnapshot.data();
    if (!requestId) return null;
    const requestRef = db.collection('passwordResetRequests').doc(requestId);
    const requestSnapshot = await transaction.get(requestRef);
    const request = requestSnapshot.data();

    if (!requestSnapshot.exists || request.status !== 'waiting' || request.expiresAt < Date.now()) return null;

    transaction.update(requestRef, { status: 'verified' });
    transaction.delete(queueRef);
    return { requestId, uid };
  });
}

async function removeExpiredPendingAccount(uid) {
  // ลบบัญชีที่รอ RFID นานเกินกำหนด
  const removed = await db.runTransaction(async (transaction) => {
    const profileRef = db.collection('users').doc(uid);
    const profileSnapshot = await transaction.get(profileRef);
    const profile = profileSnapshot.data();
    if (!profileSnapshot.exists || profile.rfidStatus !== 'pending' || !profile.rfidExpiresAt || profile.rfidExpiresAt > Date.now()) return false;
    if (String(profile.username || '').trim().toLowerCase() === EXEMPT_PENDING_USERNAME) return false;

    const usernameRef = profile.username
      ? db.collection('usernames').doc(usernameKey(profile.username))
      : null;
    const usernameSnapshot = usernameRef ? await transaction.get(usernameRef) : null;

    transaction.delete(profileRef);
    transaction.delete(db.collection('rfidEnrollmentQueue').doc(uid));
    if (usernameSnapshot?.data()?.uid === uid) transaction.delete(usernameRef);
    return true;
  });
  if (!removed) return false;

  try {
    await admin.auth().deleteUser(uid);
  } catch (error) {
    if (error.code !== 'auth/user-not-found') throw error;
  }
  return true;
}

function schedulePendingAccountRemoval(uid, expiresAt) {
  // ตั้งเวลาให้เรียกลบบัญชีเมื่อครบกำหนด
  setTimeout(() => removeExpiredPendingAccount(uid).catch(console.error), Math.max(0, expiresAt - Date.now()));
}

async function initializePendingRemovals() {
  // โหลดบัญชีทั้งหมดจากฐานข้อมูล เพื่อกำหนดการลบสำหรับบัญชีที่ยังรอ RFID
  const snapshot = await db.collection('users').where('rfidStatus', '==', 'pending').get();
  snapshot.forEach((child) => {
    const profile = child.data();
    if (!profile || profile.rfidStatus !== 'pending' || !profile.rfidExpiresAt) return;
    const expiresAt = profile.rfidExpiresAt;
    if (expiresAt <= Date.now()) {
      removeExpiredPendingAccount(child.id).catch(console.error);
    } else {
      schedulePendingAccountRemoval(child.id, expiresAt);
    }
  });
}

async function authenticate(req, res, next) {
  if (failIfUnconfigured(res)) return;
  try {
    // ดึง token จาก header Authorization ในรูปแบบ Bearer
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    req.user = await admin.auth().verifyIdToken(token);
    next();
  } catch {
    // ถ้า token ไม่ถูกต้องหรือหมดอายุ ให้ปฏิเสธการเข้าถึง
    res.status(401).json({ message: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่' });
  }
}

async function ensureProfile(uid) {
  const ref = db.collection('users').doc(uid);
  const existing = await ref.get();
  if (existing.exists) return existing.data();

  const user = await admin.auth().getUser(uid);
  const profile = {
    username: user.displayName || null,
    email: user.email || null,
    rfidStatus: 'unverified',
    rfidUid: null,
    createdAt: admin.firestore.FieldValue.serverTimestamp(),
  };
  await db.runTransaction(async (transaction) => {
    const snapshot = await transaction.get(ref);
    if (!snapshot.exists) transaction.create(ref, profile);
  });
  const saved = await ref.get();
  return saved.data();
}

async function getOwnedLockerIds(uid) {
  const snapshot = await db.collection('lockers').where('ownerUid', '==', uid).get();
  return snapshot.docs.map((document) => Number(document.id));
}

function lockerSnapshotToMap(snapshot) {
  return Object.fromEntries(snapshot.docs.map((document) => [document.id, document.data()]));
}

async function accountData(uid) {
  // รวมข้อมูลโปรไฟล์และล็อกเกอร์ของผู้ใช้
  const profile = await ensureProfile(uid);
  const ownedLockerIds = await getOwnedLockerIds(uid);
  return { profile, ownedLockerIds };
}

// เข้าสู่ระบบด้วย Username/Email และ Password
app.post('/api/login', async (req, res) => {
  if (failIfUnconfigured(res)) return;
  const { identifier, password } = req.body;
  if (!identifier || !password) return res.status(400).json({ message: 'กรอก Username/Email และ Password ให้ครบ' });

  try {
    let email = String(identifier).trim();
    if (!email.includes('@')) {
      // ค้นหา email จาก username index
      const record = await db.collection('usernames').doc(usernameKey(email)).get();
      email = record.data()?.email;
    }
    if (!email) return res.status(401).json({ message: 'Username หรือ Password ไม่ถูกต้อง' });

    // เรียก Firebase Auth REST API เพื่อยืนยันรหัสผ่าน
    const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${firebaseWebApiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true }),
    });
    const data = await response.json();
    if (!response.ok) return res.status(401).json({ message: 'Username/Email หรือ Password ไม่ถูกต้อง' });

    const decoded = await admin.auth().verifyIdToken(data.idToken);
    const profile = await ensureProfile(decoded.uid);
    const customToken = await admin.auth().createCustomToken(decoded.uid);
    res.json({
      token: data.idToken,
      customToken,
      next: profile.rfidStatus === 'pending' ? 'rfid' : 'dashboard',
    });
  } catch (error) {
    console.error('Username login failed', error);
    res.status(502).json({ message: 'ไม่สามารถเชื่อมต่อ Firebase Authentication ได้' });
  }
});

app.get('/api/health/firebase', async (req, res) => {
  if (failIfUnconfigured(res)) return;
  try {
    await db.collection('users').limit(1).get();
    res.json({ ready: true, database: 'cloud-firestore' });
  } catch (error) {
    console.error('Cloud Firestore health check failed', error);
    res.status(503).json({ ready: false, message: 'เชื่อมต่อ Cloud Firestore ไม่สำเร็จ' });
  }
});

// สมัครสมาชิกและสร้างบัญชีพร้อมคิวรอแตะ RFID
app.post('/api/register', async (req, res) => {
  if (failIfUnconfigured(res)) return;
  const { username, email, password } = req.body;
  const key = usernameKey(username);

  if (!/^[a-z0-9._-]{3,30}$/.test(key)) return res.status(400).json({ message: 'Username ต้องมี 3–30 ตัว ใช้อักษรอังกฤษ ตัวเลข . _ หรือ -' });
  if (!email || !password || password.length < 6) return res.status(400).json({ message: 'กรอกอีเมลและ Password อย่างน้อย 6 ตัวอักษร' });

  try {
    const indexRef = db.collection('usernames').doc(key);
    const existing = await indexRef.get();
    if (existing.exists) return res.status(409).json({ message: 'Username นี้ถูกใช้งานแล้ว' });

    const user = await admin.auth().createUser({ email: email.trim(), password, displayName: username.trim() });
    try {
      const expiresAt = Date.now() + SIGNUP_TIMEOUT_MS;
      const profileRef = db.collection('users').doc(user.uid);
      const enrollmentRef = db.collection('rfidEnrollmentQueue').doc(user.uid);
      await db.runTransaction(async (transaction) => {
        const usernameSnapshot = await transaction.get(indexRef);
        if (usernameSnapshot.exists) {
          const error = new Error('Username นี้ถูกใช้งานแล้ว');
          error.code = 'username-already-exists';
          throw error;
        }

        transaction.create(profileRef, {
          username: username.trim(),
          email: email.trim(),
          rfidStatus: 'pending',
          rfidUid: null,
          rfidExpiresAt: expiresAt,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        transaction.create(indexRef, { uid: user.uid, email: email.trim() });
        transaction.create(enrollmentRef, { requestedAt: admin.firestore.FieldValue.serverTimestamp() });
      });
      schedulePendingAccountRemoval(user.uid, expiresAt);
    } catch (dbError) {
      // ถ้าเขียนฐานข้อมูลไม่สำเร็จ ให้ลบผู้ใช้ที่สร้างไว้แล้วเพื่อไม่ให้ค้าง
      await admin.auth().deleteUser(user.uid);
      if (dbError.code === 'username-already-exists') {
        return res.status(409).json({ message: 'Username นี้ถูกใช้งานแล้ว' });
      }
      throw dbError;
    }

    // ทำ auto-login หลังสมัครสำเร็จ
    const response = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${firebaseWebApiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), password, returnSecureToken: true }),
    });
    const session = await response.json();
    if (!response.ok) {
      const error = new Error(session.error?.message || 'สร้างบัญชีสำเร็จ แต่ไม่สามารถเข้าสู่ระบบอัตโนมัติ');
      error.code = session.error?.message;
      throw error;
    }

    res.status(201).json({ token: session.idToken, expiresAt: Date.now() + SIGNUP_TIMEOUT_MS });
  } catch (error) {
    if (error.code === 'auth/email-already-exists') return res.status(409).json({ message: 'Email นี้ถูกใช้งานแล้ว' });
    if (error.code === 'CONFIGURATION_NOT_FOUND') return res.status(503).json({ message: 'ยังไม่ได้เปิด Email/Password ใน Firebase' });
    res.status(502).json({ message: error.message || 'สร้างบัญชีไม่สำเร็จ' });
  }
});

app.post('/api/register/profile', authenticate, async (req, res) => {
  const username = String(req.body?.username || '').trim();
  const key = usernameKey(username);
  const email = String(req.user.email || '').trim();

  if (!/^[a-z0-9._-]{3,30}$/.test(key)) {
    return res.status(400).json({ message: 'Username ต้องมี 3–30 ตัว ใช้อักษรอังกฤษ ตัวเลข . _ หรือ -' });
  }
  if (!email) return res.status(400).json({ message: 'บัญชี Firebase ไม่มีอีเมล' });

  try {
    const profileRef = db.collection('users').doc(req.user.uid);
    const usernameRef = db.collection('usernames').doc(key);
    const enrollmentRef = db.collection('rfidEnrollmentQueue').doc(req.user.uid);
    const expiresAt = Date.now() + SIGNUP_TIMEOUT_MS;
    let result;

    try {
      result = await db.runTransaction(async (transaction) => {
        const [profileSnapshot, usernameSnapshot] = await Promise.all([
          transaction.get(profileRef),
          transaction.get(usernameRef),
        ]);
        if (profileSnapshot.exists) {
          const profile = profileSnapshot.data();
          if (usernameKey(profile.username) === key && profile.email === email) {
            return { existing: true, expiresAt: profile.rfidExpiresAt || null };
          }
          return { conflict: true };
        }
        if (usernameSnapshot.exists && usernameSnapshot.data().uid !== req.user.uid) {
          return { usernameTaken: true };
        }

        transaction.set(usernameRef, { uid: req.user.uid, email });
        transaction.create(profileRef, {
          username,
          email,
          rfidStatus: 'pending',
          rfidUid: null,
          rfidExpiresAt: expiresAt,
          createdAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        transaction.set(enrollmentRef, {
          requestedAt: admin.firestore.FieldValue.serverTimestamp(),
        });
        return { expiresAt };
      });
    } catch (databaseError) {
      await admin.auth().deleteUser(req.user.uid);
      throw databaseError;
    }

    if (result.usernameTaken) {
      await admin.auth().deleteUser(req.user.uid);
      return res.status(409).json({ message: 'Username นี้ถูกใช้งานแล้ว' });
    }
    if (result.conflict) {
      return res.status(409).json({ message: 'บัญชีนี้มีโปรไฟล์อยู่แล้ว' });
    }
    if (result.existing) {
      return res.json({ expiresAt: result.expiresAt });
    }

    schedulePendingAccountRemoval(req.user.uid, expiresAt);
    res.status(201).json({ expiresAt });
  } catch (error) {
    console.error('Unable to create user profile after Firebase signup', error);
    res.status(502).json({ message: error.message || 'สร้างข้อมูลบัญชีไม่สำเร็จ' });
  }
});

// สร้างคำขอรีเซ็ตรหัสผ่าน และอาจใส่ผู้ใช้เข้า queue รอ RFID
app.post('/api/forgot-password', async (req, res) => {
  if (failIfUnconfigured(res)) return;
  const { email } = req.body;
  if (!email) return res.status(400).json({ message: 'กรอกอีเมลให้ครบ' });

  try {
    const request = await createPasswordResetRequest(email);
    res.json({ requestId: request.requestId, expiresAt: request.expiresAt, skipRfid: request.skipRfid });
  } catch (error) {
    if (error.code === 'auth/user-not-found') return res.status(404).json({ message: 'ไม่พบอีเมลนี้ในระบบ' });
    res.status(502).json({ message: error.message || 'ไม่สามารถสร้างคำขอรีเซ็ตรหัสผ่านได้' });
  }
});

// ตรวจสถานะคำขอรีเซ็ตรหัสผ่าน เพื่อให้หน้า UI รู้ว่ารีเซ็ตได้หรือยัง
app.get('/api/forgot-password/status', async (req, res) => {
  if (failIfUnconfigured(res)) return;
  const requestId = String(req.query.requestId || '').trim();
  if (!requestId) return res.status(400).json({ message: 'requestId ไม่ถูกต้อง' });

  try {
    const request = await getPasswordResetRequest(requestId);
    if (!request) return res.status(404).json({ message: 'ไม่พบคำขอรีเซ็ตรหัสผ่าน' });
    const remaining = Math.max(0, Math.ceil((request.expiresAt - Date.now()) / 1000));
    const verified = Boolean(request.skipRfid || request.status === 'verified');
    const canReset = verified || Date.now() >= request.expiresAt;
    res.json({ requestId, email: request.email, verified, canReset, expiresAt: request.expiresAt, remaining, skipRfid: request.skipRfid });
  } catch (error) {
    res.status(502).json({ message: error.message || 'ไม่สามารถอ่านสถานะคำขอได้' });
  }
});

// เปลี่ยนรหัสผ่านเมื่อคำขอพร้อมใช้งาน
app.post('/api/reset-password', async (req, res) => {
  if (failIfUnconfigured(res)) return;
  const { requestId, password } = req.body;
  if (!requestId || !password || password.length < 6) return res.status(400).json({ message: 'กรอกรหัสผ่านใหม่อย่างน้อย 6 ตัวอักษร' });

  try {
    const request = await getPasswordResetRequest(String(requestId));
    if (!request) return res.status(404).json({ message: 'ไม่พบคำขอรีเซ็ตรหัสผ่าน' });
    if (request.status === 'completed') return res.status(410).json({ message: 'คำขอนี้ถูกใช้งานแล้ว' });
    if (!request.skipRfid && request.status === 'waiting' && Date.now() < request.expiresAt) {
      return res.status(403).json({ message: 'รอให้ครบ 60 วินาทีหรือแตะบัตร RFID ที่ผูกกับอีเมลนี้ก่อน' });
    }

    await admin.auth().updateUser(request.uid, { password });
    await db.collection('passwordResetRequests').doc(String(requestId)).update({
      status: 'completed',
      completedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    res.json({ message: 'เปลี่ยนรหัสผ่านสำเร็จ' });
  } catch (error) {
    res.status(502).json({ message: error.message || 'ไม่สามารถเปลี่ยนรหัสผ่านได้' });
  }
});

// คืนข้อมูลโปรไฟล์ผู้ใช้ และรายการล็อกเกอร์ที่เป็นเจ้าของ
app.get('/api/me', authenticate, async (req, res) => {
  try {
    res.json(await accountData(req.user.uid));
  } catch {
    res.status(500).json({ message: 'อ่านข้อมูลบัญชีไม่สำเร็จ' });
  }
});

// Endpoint สำหรับ ESP32 ส่ง UID บัตร RFID มาให้
app.post('/api/rfid/scan', async (req, res) => {
  if (failIfUnconfigured(res)) return;

  const expectedDeviceKey = DEVICE_API_KEY;
  const incomingDeviceKey = String(req.headers['x-device-key'] || req.headers['X-Device-Key'] || '').trim();
  let dbDeviceKey = null;
  try {
    const snapshot = await db.collection('settings').doc('server').get();
    if (snapshot.exists) dbDeviceKey = String(snapshot.data()?.deviceApiKey || '').trim();
  } catch (e) {
    console.error('Error reading settings/server device API key from Firestore', e);
  }
  const deviceKeyMatches = expectedDeviceKey && incomingDeviceKey && (
    incomingDeviceKey === expectedDeviceKey || incomingDeviceKey === `DEVICE_API_KEY=${expectedDeviceKey}` || (dbDeviceKey && (incomingDeviceKey === dbDeviceKey || incomingDeviceKey === `DEVICE_API_KEY=${dbDeviceKey}`))
  );
  if (!deviceKeyMatches) return res.status(401).json({ message: 'Device key ไม่ถูกต้อง' });

  const cardUid = String(req.body?.cardUid || '').trim().replace(/[^a-zA-Z0-9_-]/g, '').toUpperCase();
  if (cardUid.length < 4) return res.status(400).json({ message: 'RFID card UID ไม่ถูกต้อง' });

  try {
    const cardRef = db.collection('rfidCards').doc(cardUid);
    const cardSnapshot = await cardRef.get();
    if (cardSnapshot.exists) {
      const resetResult = await verifyPasswordResetWithCard(cardUid);
      if (resetResult) {
        return res.json({ message: 'ยืนยันบัตร RFID สำหรับรีเซ็ตรหัสผ่านสำเร็จ', requestId: resetResult.requestId });
      }

      const ownerUid = cardSnapshot.data()?.uid;
      let ownerUsername = null;
      let lockerIds = [];
      if (ownerUid) {
        const profileSnap = await db.collection('users').doc(ownerUid).get();
        ownerUsername = profileSnap.data()?.username || null;
        lockerIds = await getOwnedLockerIds(ownerUid);
      }

      return res.status(409).json({
        message: 'บัตรนี้ถูกยืนยันแล้ว',
        username: ownerUsername,
        uid: ownerUid || null,
        lockerIds,
      });
    }

    const enrollment = await db.runTransaction(async (transaction) => {
      const currentCard = await transaction.get(cardRef);
      if (currentCard.exists) return { alreadyAssigned: currentCard.data() };

      const queueQuery = db.collection('rfidEnrollmentQueue').orderBy('requestedAt', 'asc').limit(1);
      const queueSnapshot = await transaction.get(queueQuery);
      if (queueSnapshot.empty) return { none: true };

      const queueDocument = queueSnapshot.docs[0];
      const uid = queueDocument.id;
      const profileRef = db.collection('users').doc(uid);
      const lockersRef = db.collection('lockers');
      const [profileSnapshot, lockersSnapshot] = await Promise.all([
        transaction.get(profileRef),
        transaction.get(lockersRef),
      ]);
      if (!profileSnapshot.exists || profileSnapshot.data().rfidStatus !== 'pending') {
        transaction.delete(queueDocument.ref);
        return { stale: true };
      }

      const freeLocker = lockersSnapshot.docs
        .sort((left, right) => Number(left.id) - Number(right.id))
        .find((document) => !document.data().ownerUid);

      transaction.update(profileRef, { rfidStatus: 'verified', rfidUid: cardUid });
      transaction.create(cardRef, {
        uid,
        verifiedAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      transaction.delete(queueDocument.ref);
      if (freeLocker) transaction.update(freeLocker.ref, { ownerUid: uid });

      return { uid, username: profileSnapshot.data().username || null, lockerId: freeLocker?.id || null };
    });

    if (enrollment.alreadyAssigned) {
      const resetResult = await verifyPasswordResetWithCard(cardUid);
      if (resetResult) {
        return res.json({ message: 'ยืนยันบัตร RFID สำหรับรีเซ็ตรหัสผ่านสำเร็จ', requestId: resetResult.requestId });
      }

      const ownerUid = enrollment.alreadyAssigned.uid || null;
      const profileSnapshot = ownerUid ? await db.collection('users').doc(ownerUid).get() : null;
      const lockerIds = ownerUid ? await getOwnedLockerIds(ownerUid) : [];
      return res.status(409).json({
        message: 'บัตรนี้ถูกยืนยันแล้ว',
        username: profileSnapshot?.data()?.username || null,
        uid: ownerUid,
        lockerIds,
      });
    }
    if (enrollment.none || enrollment.stale) {
      return res.status(202).json({ message: 'ไม่มีผู้ใช้รอยืนยัน RFID' });
    }
    if (enrollment.lockerId) console.log('Auto-assigned locker', enrollment.lockerId, 'to uid', enrollment.uid);

    const lockerIds = await getOwnedLockerIds(enrollment.uid);
    res.json({ message: 'ยืนยันบัตร RFID สำเร็จ', username: enrollment.username, uid: enrollment.uid, lockerIds });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'บันทึกบัตร RFID ไม่สำเร็จ' });
  }
});

app.get('/api/lockers', authenticate, async (req, res) => {
  try {
    const snapshot = await db.collection('lockers').where('ownerUid', '==', req.user.uid).get();
    res.json({ lockers: lockerSnapshotToMap(snapshot) });
  } catch {
    res.status(500).json({ message: 'อ่านข้อมูลล็อกเกอร์ไม่สำเร็จ' });
  }
});

// ควบคุมล็อกเกอร์ทั้งล็อคและปลดล็อคโดยผู้ใช้ที่เป็นเจ้าของ
app.post('/api/lockers/:id', authenticate, async (req, res) => {
  const id = Number(req.params.id);
  const { action } = req.body;
  if (![1, 2, 3].includes(id) || !['lock', 'unlock'].includes(action)) return res.status(400).json({ message: 'คำสั่งล็อกเกอร์ไม่ถูกต้อง' });

  try {
    const lockerRef = db.collection('lockers').doc(String(id));
    const eventRef = db.collection('events').doc();
    const state = action === 'unlock' ? 'open' : 'locked';
    const updated = await db.runTransaction(async (transaction) => {
      const lockerSnapshot = await transaction.get(lockerRef);
      if (!lockerSnapshot.exists || lockerSnapshot.data().ownerUid !== req.user.uid) return false;

      transaction.update(lockerRef, {
        state,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
        updatedBy: req.user.uid,
      });
      transaction.create(eventRef, {
        lockerId: id,
        action,
        by: req.user.uid,
        at: admin.firestore.FieldValue.serverTimestamp(),
      });
      return true;
    });
    if (!updated) return res.status(403).json({ message: 'คุณไม่มีสิทธิ์ควบคุมล็อกเกอร์ช่องนี้' });

    const lockersSnapshot = await db.collection('lockers').where('ownerUid', '==', req.user.uid).get();
    res.json({ lockers: lockerSnapshotToMap(lockersSnapshot) });
  } catch (error) {
    console.error('Unable to update locker in Firestore', error);
    res.status(500).json({ message: 'บันทึกคำสั่งลง Firebase ไม่สำเร็จ' });
  }
});
app.post('/owner/login', (req, res) => {
  const { deviceKey } = req.body;
  const key = String(deviceKey || '').trim();

  if (!key || key !== DEVICE_API_KEY) {
    return res.status(401).json({ message: 'Device API Key ไม่ถูกต้อง' });
  }

  // สร้าง session token ให้ owner
  const token = crypto.randomBytes(32).toString('hex');
  ownerSessions.set(token, { username: 'owner', expiresAt: Date.now() + OWNER_SESSION_TTL })

  // ตั้ง cookie ให้ browser เก็บ session ไว้
  res.setHeader('Set-Cookie', `ownerSession=${token}; HttpOnly; Path=/; Max-Age=${OWNER_SESSION_TTL / 1000}`);
  res.json({ message: 'เข้าสู่ระบบสำเร็จ' });
});

async function startServer() {
  const production = process.env.NODE_ENV === 'production';
  const distDir = path.join(__dirname, 'dist');
  const httpServer = http.createServer(app);

  if (production) {
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
      throw new Error('Production frontend is missing. Run "npm run build" before starting the server.');
    }
    app.use(express.static(distDir));
  } else {
    const { createServer } = await import('vite');
    const vite = await createServer({
      configFile: path.join(__dirname, 'vite.config.js'),
      server: { middlewareMode: true, hmr: { server: httpServer } },
      appType: 'mpa',
    });
    viteDevServer = vite;
    app.use(vite.middlewares);
  }

  const port = process.env.PORT || 3000;
  httpServer.listen(port, () => {
    if (configured()) {
      initializePendingRemovals().catch(console.error);
    }
    console.log(`Smart Locker: http://localhost:${port}`);
  });
}

module.exports = app;

if (require.main === module) {
  startServer().catch((error) => {
    console.error('Unable to start Smart Locker:', error);
    process.exitCode = 1;
  });
}
