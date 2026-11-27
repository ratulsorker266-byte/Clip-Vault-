import { useId } from 'react';

interface BrandLogoProps {
  size?: number;
}

export function BrandLogo({ size = 34 }: BrandLogoProps) {
  const uid = useId();
  const tileId = `cv-tile-${uid}`;
  const rimId = `cv-rim-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="shrink-0 drop-shadow-[0_2px_10px_rgba(109,40,217,0.35)]"
    >
      <defs>
        <linearGradient id={tileId} x1="4" y1="2" x2="60" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#9333EA" />
          <stop offset="48%" stopColor="#7C3AED" />
          <stop offset="100%" stopColor="#4338CA" />
        </linearGradient>
        <linearGradient id={rimId} x1="4" y1="2" x2="60" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.55" />
          <stop offset="50%" stopColor="#DDD6FE" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#312E81" stopOpacity="0.35" />
        </linearGradient>
      </defs>

      {/* High-visibility electric violet architectural emblem */}
      <rect x="2" y="2" width="60" height="60" rx="14" fill={`url(#${tileId})`} />
      <rect
        x="2.75"
        y="2.75"
        width="58.5"
        height="58.5"
        rx="13.25"
        stroke={`url(#${rimId})`}
        strokeWidth="1.5"
      />

      {/* Bold C-Vault Aperture Ring (8.2px solid stroke weight for crisp far-distance visibility) */}
      <path
        d="M41.18 15.42 A20 20 0 1 0 41.18 48.58 L36.60 41.78 A11.8 11.8 0 1 1 36.60 22.22 Z"
        fill="#FFFFFF"
      />

      {/* Bold Centered Media Play Core */}
      <path
        d="M27.5 22.5 L50 32 L27.5 41.5 Z"
        fill="#FFFFFF"
        stroke="#FFFFFF"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
    </svg>
  );
}
