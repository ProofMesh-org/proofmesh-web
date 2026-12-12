import { useState } from 'react';
import './GithubAvatar.css';

export function githubAvatarUrl(login: string, size = 96) {
  return `https://github.com/${encodeURIComponent(login)}.png?size=${Math.max(64, Math.round(size * 2))}`;
}

/** GitHub avatar with a deterministic initial fallback for offline/error cases. */
export function GithubAvatar({
  login,
  size = 52,
  className = '',
}: {
  login: string;
  size?: number;
  className?: string;
}) {
  const [failed, setFailed] = useState(false);
  const initial = (login.trim().slice(0, 1) || '?').toUpperCase();
  const classes = `github-avatar ${className}`.trim();
  const style = { width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.36)) };

  if (!login.trim() || failed) {
    return (
      <span className={classes} style={style} aria-hidden="true">
        {initial}
      </span>
    );
  }

  return (
    <img
      className={classes}
      style={style}
      src={githubAvatarUrl(login, size)}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
    />
  );
}
