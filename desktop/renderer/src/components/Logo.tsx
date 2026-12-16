import { useId } from "react";

/**
 * 应用图标：深色圆角方形底板（squircle）+ 折角几何 M（青绿渐变 / 内发光 / 细描边）。
 * 造型与 build/icon.svg、build/icon.png 一致（不再是整圆，任务栏里不显“圆点”）。
 */
export function Logo({ size = 20, className }: { size?: number; className?: string }) {
  const uid = useId().replace(/:/g, "");
  const gBg = `${uid}-bg`;
  const gEdge = `${uid}-edge`;
  const gGlow = `${uid}-glow`;
  const gM = `${uid}-m`;
  const gTop = `${uid}-top`;
  const clip = `${uid}-clip`;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-label="M-Harness" role="img">
      <defs>
        <linearGradient id={gBg} x1="12" y1="1" x2="12" y2="23" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#18293b" />
          <stop offset="55%" stopColor="#0e1624" />
          <stop offset="100%" stopColor="#080f18" />
        </linearGradient>
        <linearGradient id={gEdge} x1="12" y1="1" x2="12" y2="23" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3d6f7c" stopOpacity="0.9" />
          <stop offset="45%" stopColor="#1a3340" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#0a1620" stopOpacity="0.9" />
        </linearGradient>
        <radialGradient id={gGlow} cx="12" cy="9.8" r="10.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2fe3cc" stopOpacity="0.28" />
          <stop offset="55%" stopColor="#128a9c" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#081019" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={gTop} x1="12" y1="1" x2="12" y2="11" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.08" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={gM} x1="5.25" y1="5.8" x2="18.75" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f0fffc" />
          <stop offset="38%" stopColor="#6cf0dc" />
          <stop offset="100%" stopColor="#0f9fb6" />
        </linearGradient>
        <clipPath id={clip}>
          <rect x="1.125" y="1.125" width="21.75" height="21.75" rx="4.6875" />
        </clipPath>
      </defs>
      <rect x="1.125" y="1.125" width="21.75" height="21.75" rx="4.6875" fill={`url(#${gBg})`} />
      <g clipPath={`url(#${clip})`}>
        <rect x="1.125" y="1.125" width="21.75" height="21.75" fill={`url(#${gGlow})`} />
        <rect x="1.125" y="1.125" width="21.75" height="11.25" fill={`url(#${gTop})`} />
      </g>
      <rect x="1.125" y="1.125" width="21.75" height="21.75" rx="4.6875" fill="none" stroke={`url(#${gEdge})`} strokeWidth="0.5625" />
      <path d="M5.0625 17.8125 V6.1875 H8.0625 L12 11.625 L15.9375 6.1875 H18.9375 V17.8125 H16.125 V10.875 L12 16.5 L7.875 10.875 V17.8125 Z" fill={`url(#${gM})`} />
    </svg>
  );
}
