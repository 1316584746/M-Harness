import { useId } from "react";

/** 应用图标：深色圆底 + 锐角几何 M（青绿渐变）。与 build/icon.png 同一套造型 */
export function Logo({ size = 20, className }: { size?: number; className?: string }) {
  const gid = useId().replace(/:/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" className={className} aria-label="M-Harness" role="img">
      <defs>
        <linearGradient id={gid} x1="6" y1="5" x2="18" y2="19" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#9af8ea" />
          <stop offset="50%" stopColor="#3edcc8" />
          <stop offset="100%" stopColor="#1a9faf" />
        </linearGradient>
      </defs>
      <circle cx="12" cy="12" r="12" fill="#14171f" />
      <circle cx="12" cy="12" r="9.45" fill="none" stroke="#2a3142" strokeWidth="0.7" />
      {/* 立柱底端内收成尖，中间深 V，整体偏科技感 */}
      <path
        fill={`url(#${gid})`}
        d="M5.15 6.4c0-.4.32-.72.72-.72h1.7c.27 0 .52.15.65.39L12 14.35l3.78-8.28c.13-.24.38-.39.65-.39h1.7c.4 0 .72.32.72.72v10.95c0 .55-.6.86-1.05.55l-2.55-1.85V9.15L12.7 14.9c-.2.42-.62.7-1.08.7h-.24c-.46 0-.88-.28-1.08-.7L8.7 9.15v6.95L6.15 17.9c-.45.31-1.05 0-1.05-.55V6.4z"
      />
    </svg>
  );
}
