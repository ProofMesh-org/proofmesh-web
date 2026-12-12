import { useState } from 'react';
import './GithubAvatar.css';

export function githubAvatarUrl(login: string | null | undefined, size = 96) {
  const name = login?.trim() ?? '';
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(name)) return '';
  return `https://github.com/${encodeURIComponent(name)}.png?size=${Math.max(64, Math.round(size * 2))}`;
}

/** GitHub avatar with a deterministic initial fallback for offline/error cases. */
export function GithubAvatar({
  login,
  size = 52,
  className = '',
}: {
  login?: string | null;
  size?: number;
  className?: string;
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = githubAvatarUrl(login, size);
  const initial = (login?.trim().slice(0, 1) || '?').toUpperCase();
  const classes = `github-avatar ${className}`.trim();
  const style = { width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.36)) };

  if (!src || failedSrc === src) {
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
      src={src}
      alt=""
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(src)}
      onLoad={() => setFailedSrc(null)}
    />
  );
}
