import { signInWithCustomToken, signInWithEmailAndPassword, signOut } from 'firebase/auth';
import { auth } from './firebase-client.js';
import './theme.js';

const form = document.querySelector('#loginForm');
const error = document.querySelector('#error');
const identifierInput = document.getElementById('identifier');
const passwordInput = document.getElementById('password');

document.querySelectorAll('.toggle-password').forEach((button) => {
  const targetInput = document.getElementById(button.dataset.target);
  button.addEventListener('click', () => {
    const showPassword = targetInput.type === 'password';
    targetInput.type = showPassword ? 'text' : 'password';
    button.textContent = showPassword ? 'ซ่อน' : 'แสดง';
  });
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  error.classList.remove('show');

  const submitButton = form.querySelector('button[type=submit]');
  submitButton.textContent = 'กำลังเข้าสู่ระบบ...';
  submitButton.disabled = true;

  try {
    const identifier = identifierInput.value.trim();
    let credential;
    let next;

    if (identifier.includes('@')) {
      credential = await signInWithEmailAndPassword(auth, identifier, passwordInput.value);
      const token = await credential.user.getIdToken();
      const response = await fetch('/api/me', {
        headers: { Authorization: `Bearer ${token}` },
      });
      const profile = await response.json();
      if (!response.ok) throw new Error(profile.message || 'อ่านข้อมูลบัญชีไม่สำเร็จ');
      next = profile.profile.rfidStatus === 'pending' ? 'rfid' : 'dashboard';
    } else {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ identifier, password: passwordInput.value }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.message || 'เข้าสู่ระบบไม่สำเร็จ');
      if (!data.customToken) throw new Error('เซิร์ฟเวอร์ไม่ส่ง Firebase custom token กลับมา');

      credential = await signInWithCustomToken(auth, data.customToken);
      next = data.next;
    }

    localStorage.setItem('lockerToken', await credential.user.getIdToken());
    location.href = next === 'rfid' ? '/rfid-enroll.html' : '/dashboard.html';
  } catch (loginError) {
    if (auth.currentUser) {
      try {
        await signOut(auth);
      } catch (signOutError) {
        console.error('Unable to clear Firebase session after login failure', signOutError);
      }
    }
    error.textContent = loginError.message || 'เข้าสู่ระบบไม่สำเร็จ';
    error.classList.add('show');
  } finally {
    submitButton.textContent = 'Login';
    submitButton.disabled = false;
  }
});
