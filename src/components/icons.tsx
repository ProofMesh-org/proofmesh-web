/* Brand logo and inline SVG icons. Icons are decorative: callers label the
 * surrounding control. The GitHub mark is from GitHub Octicons (MIT). */

import { useId, type ImgHTMLAttributes, type SVGProps } from 'react';
import logoUrl from '@/assets/proofmesh-logo.png';

type IconProps = SVGProps<SVGSVGElement>;

const base = (props: IconProps): IconProps => ({
  'aria-hidden': true,
  focusable: false,
  ...props,
});

/** Official ProofMesh mark (the ProofMesh-org GitHub avatar). Decorative by default. */
export function BrandLogo({ size = 28, ...props }: { size?: number } & ImgHTMLAttributes<HTMLImageElement>) {
  return <img src={logoUrl} width={size} height={size} alt="" decoding="async" {...props} />;
}

/** Hero mark from the provided proofmesh_logo.svg. The square and ink follow
 *  theme variables so the mark stays legible on the light and dark grounds. */
export function ProofMeshMark({
  size = 64,
  className,
  ...props
}: { size?: number } & SVGProps<SVGSVGElement>) {
  const clipId = useId().replace(/:/g, '');
  return (
    <svg
      viewBox="0 0 36 36"
      width={size}
      height={size}
      className={className ? `proofmesh-mark ${className}` : 'proofmesh-mark'}
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <rect className="proofmesh-mark-bg" width="36" height="36" rx="6" />
      <defs>
        <clipPath id={clipId}>
          <polygon points="7,26 18,8 29,26" />
        </clipPath>
      </defs>
      <path
        className="proofmesh-mark-stroke"
        fill="none"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M 7 26 L 18 8 L 29 26 Z"
      />
      <g clipPath={`url(#${clipId})`}>
        <path
          className="proofmesh-mark-stroke"
          fill="none"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M 7 26 l16-10 M 12 18 l17 8"
        />
      </g>
      <circle className="proofmesh-mark-fill" cx="18" cy="8" r="3" />
      <circle className="proofmesh-mark-fill" cx="7" cy="26" r="3" />
      <circle className="proofmesh-mark-fill" cx="29" cy="26" r="3" />
    </svg>
  );
}

export function ArrowIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" {...base(props)}>
      <path d="M3 8h10M9 4l4 4-4 4" />
    </svg>
  );
}

export function GithubMark(props: IconProps) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" {...base(props)}>
      <path d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z" />
    </svg>
  );
}

export function SunIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" {...base(props)}>
      <circle cx="12" cy="12" r="4.2" />
      <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" />
    </svg>
  );
}

export function MoonIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" {...base(props)}>
      <path d="M20 14.6A8.2 8.2 0 0 1 9.4 4a8.2 8.2 0 1 0 10.6 10.6z" />
    </svg>
  );
}

export function CopyIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" {...base(props)}>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2.2" />
      <path d="M15.5 8.5V6.7a2.2 2.2 0 0 0-2.2-2.2H6.7a2.2 2.2 0 0 0-2.2 2.2v6.6a2.2 2.2 0 0 0 2.2 2.2h1.8" />
    </svg>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" {...base(props)}>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}
