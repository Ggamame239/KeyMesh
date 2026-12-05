const themeKey = 'keymesh-theme';
const root = document.documentElement;

function applyTheme(theme) {
  const activeTheme = theme === 'dark' ? 'dark' : 'light';
  root.dataset.theme = activeTheme;
  document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
    const nextTheme = activeTheme === 'dark' ? 'light' : 'dark';
    button.textContent = activeTheme === 'dark' ? '☀' : '☾';
    button.setAttribute('aria-label', `Switch to ${nextTheme} theme`);
    button.title = `Switch to ${nextTheme} theme`;
  });
}

applyTheme(root.dataset.theme || localStorage.getItem(themeKey));

document.querySelectorAll('[data-theme-toggle]').forEach((button) => {
  button.addEventListener('click', () => {
    const nextTheme = root.dataset.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(themeKey, nextTheme);
    applyTheme(nextTheme);
  });
});
