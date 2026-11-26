import { useId } from 'react';

interface BrandLogoProps {
  size?: number;
}

export function BrandLogo({ size = 30 }: BrandLogoProps) {
  const uid = useId();
  const bgId = `clipvault-bg-${uid}`;
  const fgId = `clipvault-fg-${uid}`;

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
        <linearGradient id={bgId} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#0EA5E9" />
          <stop offset="100%" stopColor="#0369A1" />
        </linearGradient>
        <linearGradient id={fgId} x1="20" y1="16" x2="46" y2="48" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#E0F2FE" />
        </linearGradient>
      </defs>
      <rect x="4" y="4" width="56" height="56" rx="15" fill={`url(#${bgId})`} />
      <rect
        x="5"
        y="5"
        width="54"
        height="54"
        rx="14"
        stroke="#FFFFFF"
        strokeOpacity="0.22"
        strokeWidth="2"
      />
      <path
        d="M23 18.5C23 17.3954 23.8954 16.5 25 16.5H39C40.1046 16.5 41 17.3954 41 18.5V30.5H46.2C47.5629 30.5 48.2156 32.1743 47.2131 33.0966L33.3547 45.8464C32.5912 46.5488 31.4088 46.5488 30.6453 45.8464L16.7869 33.0966C15.7844 32.1743 16.4371 30.5 17.8 30.5H23V18.5Z"
        fill={`url(#${fgId})`}
      />
      <path
        d="M29 22.5L36.5 26.8301C37.1667 27.215 37.1667 28.1773 36.5 28.5622L29 32.8923C28.3333 33.2772 27.5 32.7961 27.5 32.0263V23.366C27.5 22.5962 28.3333 22.1151 29 22.5Z"
        fill="#0369A1"
      />
      <rect x="18" y="49" width="28" height="3.5" rx="1.75" fill="#FFFFFF" fillOpacity="0.92" />
    </svg>
  );
}
