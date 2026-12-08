export function Logo({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 30 30" aria-hidden="true">
      <rect x="2" y="4" width="26" height="12" rx="3" fill="#1B1B19" />
      <rect x="7" y="12" width="16" height="16" fill="#FFFEFA" stroke="#1B1B19" strokeWidth="2" />
      <path d="M10 18h10M10 22h6" stroke="#1B1B19" strokeWidth="2" strokeLinecap="round" />
    </svg>
  );
}
