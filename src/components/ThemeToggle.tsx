/* Theme toggle button — intentionally free of session/endpoint/feature imports
 * so standalone entry points like `/welcome` stay isolated from the main app chunk. */

import { useTheme } from '@/core/theme';
import { MoonIcon, SunIcon } from './icons';

export function ThemeToggle() {
  const { theme, toggle } = useTheme();
  const dark = theme === 'dark';
  return (
    <button
      type="button"
      className="icon-button theme-toggle"
      onClick={toggle}
      aria-pressed={dark}
      aria-label={dark ? '切换到亮色主题' : '切换到暗色主题'}
      title={dark ? '切换到亮色主题' : '切换到暗色主题'}
    >
      <span className="theme-icons" aria-hidden="true">
        <SunIcon className="theme-icon theme-icon-sun" />
        <MoonIcon className="theme-icon theme-icon-moon" />
      </span>
    </button>
  );
}
