import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const publicRoot = resolve(projectRoot, 'public');

export default defineConfig({
  root: publicRoot,
  envDir: projectRoot,
  publicDir: false,
  build: {
    outDir: resolve(projectRoot, 'dist'),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        index: resolve(publicRoot, 'index.html'),
        register: resolve(publicRoot, 'register.html'),
        dashboard: resolve(publicRoot, 'dashboard.html'),
        rfidEnroll: resolve(publicRoot, 'rfid-enroll.html'),
        forgotPassword: resolve(publicRoot, 'forgot-password.html'),
        forgotPasswordWait: resolve(publicRoot, 'forgot-password-wait.html'),
        resetPassword: resolve(publicRoot, 'reset-password.html'),
        owner: resolve(publicRoot, 'owner.html'),
        ownerLogin: resolve(publicRoot, 'owner-login.html'),
      },
    },
  },
});
