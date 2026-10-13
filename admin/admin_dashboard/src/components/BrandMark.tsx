/** The AfriCart mark: a gold sun rising over the savanna behind the "A". Decorative. */
export function BrandMark() {
  return (
    <span className="brand__mark" aria-hidden="true">
      <svg viewBox="0 0 36 36" focusable="false">
        <rect width="36" height="36" rx="11" fill="#0f7b5f" />
        <circle cx="26" cy="27" r="10" fill="#e0a22a" />
        <path d="M0 27 Q 9 22 18 26 T 36 25 V36 H0 Z" fill="#0c2a21" />
        <path d="M11.5 25.5 L18 9 L24.5 25.5 M14 19.5 H22" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  );
}
