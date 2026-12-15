import { useId } from "react";

/**
 * 应用图标：深色圆底 + 圆角胶囊立柱 / 软 V（青绿能量渐变 / 光晕 / 刻度环）。
 * 造型与 build/icon.svg、build/icon.png 一致。
 */
export function Logo({ size = 20, className }: { size?: number; className?: string }) {
  const uid = useId().replace(/:/g, "");
  const gM = `${uid}-m`;
  const gRing = `${uid}-ring`;
  const gGlow = `${uid}-glow`;
  const gArc = `${uid}-arc`;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-label="M-Harness" role="img">
      <defs>
        <linearGradient id={gM} x1="6" y1="5" x2="18" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#f2fffc" />
          <stop offset="40%" stopColor="#55edd9" />
          <stop offset="100%" stopColor="#0a7f95" />
        </linearGradient>
        <linearGradient id={gRing} x1="2.5" y1="2.5" x2="21.5" y2="21.5" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#7af5e6" stopOpacity="0.95" />
          <stop offset="50%" stopColor="#1f6b78" stopOpacity="0.4" />
          <stop offset="100%" stopColor="#9afbf0" stopOpacity="0.85" />
        </linearGradient>
        <radialGradient id={gGlow} cx="12" cy="11.2" r="9.4" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3ce8d4" stopOpacity="0.48" />
          <stop offset="55%" stopColor="#148a9c" stopOpacity="0.14" />
          <stop offset="100%" stopColor="#080d14" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={gArc} x1="12" y1="2" x2="22" y2="12" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#dfffff" stopOpacity="1" />
          <stop offset="100%" stopColor="#3ce8d4" stopOpacity="0.12" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="12" fill="#080d14" />
      <circle cx="12" cy="12" r="10.5" fill={`url(#${gGlow})`} />
      <circle
        cx="12"
        cy="12"
        r="10.75"
        fill="none"
        stroke="#2a6874"
        strokeWidth="0.55"
        strokeDasharray="0.65 1.45"
        strokeLinecap="round"
      />
      <circle cx="12" cy="12" r="9.45" fill="none" stroke={`url(#${gRing})`} strokeWidth="1" />
      <path
        d="M18.9 7.05 A8.85 8.85 0 0 0 14.35 3.65"
        fill="none"
        stroke={`url(#${gArc})`}
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      {[
        [12, 2.55],
        [21.45, 12],
        [12, 21.45],
        [2.55, 12],
      ].map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="0.55" fill="#6aeee0" opacity={i % 2 === 0 ? 0.9 : 0.55} />
      ))}
      <rect x="5.05" y="7.1" width="3.4" height="9.75" rx="1.7" fill={`url(#${gM})`} />
      <rect x="15.55" y="7.1" width="3.4" height="9.75" rx="1.7" fill={`url(#${gM})`} />
      <path
        d="M6.75 8.45 L12 15.75 L17.25 8.45"
        fill="none"
        stroke={`url(#${gM})`}
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
