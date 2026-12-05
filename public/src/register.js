import {
  createUserWithEmailAndPassword,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { auth } from './firebase-client.js';
import './theme.js';

const form = document.querySelector('#registerForm');
const error = document.querySelector('#error');
const usernameInput = document.getElementById('username');
const emailInput = document.getElementById('email');
const passwordInput = document.getElementById('password');
const confirmPasswordInput = document.getElementById('confirmPassword');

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

  if (passwordInput.value !== confirmPasswordInput.value) {
    error.textContent = 'Password และ Confirm Password ไม่ตรงกัน';
    error.classList.add('show');
    return;
  }

  const submitButton = form.querySelector('button[type=submit]');
  submitButton.disabled = true;
  submitButton.textContent = 'กำลังสร้างบัญชี...';

  let createdUser = null;
  try {
    const readinessResponse = await fetch('/api/health/firebase');
    const readiness = await readinessResponse.json();
    if (!readinessResponse.ok) {
      throw new Error(readiness.message || 'ระบบ Firebase ยังไม่พร้อม');
    }

    const credential = await createUserWithEmailAndPassword(
      auth,
      emailInput.value.trim(),
      passwordInput.value,
    );
    createdUser = credential.user;
    await updateProfile(createdUser, { displayName: usernameInput.value.trim() });

    const response = await fetch('/api/register/profile', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${await createdUser.getIdToken()}`,
      },
      body: JSON.stringify({ username: usernameInput.value.trim() }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.message || 'สร้างข้อมูลบัญชีไม่สำเร็จ');

    localStorage.setItem('lockerToken', await createdUser.getIdToken());
    localStorage.setItem('rfidExpiresAt', data.expiresAt || '');
    location.href = '/rfid-enroll.html';
  } catch (registrationError) {
    if (createdUser && auth.currentUser) {
      try {
        await signOut(auth);
      } catch (signOutError) {
        console.error('Unable to clear Firebase session after registration failure', signOutError);
      }
    }
    error.textContent = registrationError.message || 'สร้างบัญชีไม่สำเร็จ';
    error.classList.add('show');
  } finally {
    submitButton.disabled = false;
    submitButton.textContent = 'Create Account';
  }
});
