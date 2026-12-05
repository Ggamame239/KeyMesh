import { signOut } from 'firebase/auth';
import { auth } from './firebase-client.js';
import './theme.js';

document.getElementById('logout').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  button.disabled = true;

  try {
    await signOut(auth);
    localStorage.removeItem('lockerToken');
    localStorage.removeItem('rfidExpiresAt');
    location.href = '/';
  } catch (error) {
    document.getElementById('message').textContent = error.message || 'ออกจากระบบไม่สำเร็จ';
    button.disabled = false;
  }
});
