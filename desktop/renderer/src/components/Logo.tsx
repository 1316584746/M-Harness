import { useId } from "react";

/**
 * 应用图标：深色圆角方形底 + 六边形轮廓 + 青→蓝→紫渐变 M（左斜光晕、三个节点光点、两侧刻度）。
 * 造型与 build/icon.svg、build/icon.png 一致（2026-12-21 按新标重绘，三处同源）。
 */
export function Logo({ size = 20, className }: { size?: number; className?: string }) {
  const uid = useId().replace(/:/g, "");
  const gBg = `${uid}-bg`;
  const gM = `${uid}-m`;
  const gHex = `${uid}-hex`;
  const gTickL = `${uid}-tickl`;
  const gTickR = `${uid}-tickr`;
  const gGlow = `${uid}-glow`;
  const fSoft = `${uid}-soft`;
  return (
    <svg width={size} height={size} viewBox="0 0 512 512" className={className} aria-label="M-Harness" role="img">
      <defs>
        <radialGradient id={gBg} cx="50%" cy="46%" r="72%">
          <stop offset="0%" stopColor="#1c2f55" />
          <stop offset="55%" stopColor="#0b1428" />
          <stop offset="100%" stopColor="#04060d" />
        </radialGradient>
        <linearGradient id={gM} x1="0%" y1="0%" x2="100%" y2="0%">
          <stop offset="0%" stopColor="#17dcff" />
          <stop offset="38%" stopColor="#2b9bff" />
          <stop offset="72%" stopColor="#4f6bff" />
          <stop offset="100%" stopColor="#a259ff" />
        </linearGradient>
        <linearGradient id={gHex} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#1fb9e8" />
          <stop offset="55%" stopColor="#2f6bff" />
          <stop offset="100%" stopColor="#8a5cff" />
        </linearGradient>
        <linearGradient id={gTickL} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#22b8e6" />
          <stop offset="100%" stopColor="#14608f" />
        </linearGradient>
        <linearGradient id={gTickR} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#6f5cff" />
          <stop offset="100%" stopColor="#3f46c8" />
        </linearGradient>
        <radialGradient id={gGlow} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#35c8ff" stopOpacity="0.22" />
          <stop offset="100%" stopColor="#35c8ff" stopOpacity="0" />
        </radialGradient>
        <filter id={fSoft} x="-60%" y="-60%" width="220%" height="220%">
          <feGaussianBlur stdDeviation="7" />
        </filter>
      </defs>
      <rect x="6" y="6" width="500" height="500" rx="112" fill={`url(#${gBg})`} />
      <ellipse cx="256" cy="262" rx="200" ry="185" fill={`url(#${gGlow})`} />
      <polygon points="256,86 408,174 408,350 256,438 104,350 104,174" fill="none" stroke={`url(#${gHex})`} strokeWidth="5" strokeLinejoin="round" opacity="0.9" />
      <rect x="78" y="198" width="9" height="128" rx="4.5" fill={`url(#${gTickL})`} />
      <rect x="425" y="198" width="9" height="128" rx="4.5" fill={`url(#${gTickR})`} />
      <path d="M110 372 L110 150 L140 128 L256 342 L372 128 L402 150 L402 372 L330 372 L330 242 L256 286 L182 242 L182 372 Z" fill={`url(#${gM})`} />
      <line x1="162" y1="190" x2="250" y2="316" stroke="#7ceeff" strokeWidth="13" strokeLinecap="round" opacity="0.5" filter={`url(#${fSoft})`} />
      <line x1="162" y1="190" x2="250" y2="316" stroke="#c9fbff" strokeWidth="6" strokeLinecap="round" opacity="0.95" />
      <circle cx="146" cy="340" r="19" fill="none" stroke="#1fb6d9" strokeWidth="4" opacity="0.75" />
      <circle cx="146" cy="340" r="11" fill="#2ee6ff" />
      <circle cx="366" cy="340" r="9" fill="#c9a7ff" />
      <circle cx="256" cy="330" r="21" fill="none" stroke="#35d5ff" strokeWidth="4" opacity="0.9" />
      <circle cx="256" cy="330" r="12" fill="#eafcff" />
    </svg>
  );
}
