import { useId } from 'react';

interface BrandLogoProps {
  size?: number;
}

export function BrandLogo({ size = 30 }: BrandLogoProps) {
  const uid = useId();
  const baseId = `cv-base-${uid}`;
  const rimId = `cv-rim-${uid}`;
  const arcId = `cv-arc-${uid}`;
  const chevronId = `cv-chevron-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <defs>
        <linearGradient id={baseId} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#182235" />
          <stop offset="55%" stopColor="#0B1120" />
          <stop offset="100%" stopColor="#030712" />
        </linearGradient>
        <linearGradient id={rimId} x1="8" y1="4" x2="56" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.28" />
          <stop offset="50%" stopColor="#38BDF8" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.06" />
        </linearGradient>
        <linearGradient id={arcId} x1="16" y1="13" x2="48" y2="39" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#CBD5E1" />
        </linearGradient>
        <linearGradient id={chevronId} x1="18" y1="39" x2="46" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="55%" stopColor="#0EA5E9" />
          <stop offset="100%" stopColor="#0284C7" />
        </linearGradient>
      </defs>

      {/* Machined obsidian squircle housing */}
      <rect x="4" y="4" width="56" height="56" rx="16" fill={`url(#${baseId})`} />
      <rect
        x="4.75"
        y="4.75"
        width="54.5"
        height="54.5"
        rx="15.25"
        stroke={`url(#${rimId})`}
        strokeWidth="1.5"
      />

      {/* 240° Vault Aperture Ring */}
      <path
        d="M18.14 37 A16 16 0 1 1 45.86 37 L41.09 34.25 A10.5 10.5 0 1 0 22.91 34.25 Z"
        fill={`url(#${arcId})`}
      />

      {/* Centered Media Play Core */}
      <path
        d="M29.4 24.4 L37.4 29 L29.4 33.6 Z"
        fill="#FFFFFF"
        stroke="#FFFFFF"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />

      {/* Luminous Capture V-Chevron */}
      <path
        d="M20.8 39.2 L32 46.1 L43.2 39.2 L45.7 43.2 L33.1 50.95 C32.42 51.37 31.58 51.37 30.9 50.95 L18.3 43.2 Z"
        fill={`url(#${chevronId})`}
      />
    </svg>
  );
}
