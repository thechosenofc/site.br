import type { ReactNode } from 'react';

function Svg({ children, size = 28 }: { children: ReactNode; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export const IdCardIcon = () => (
  <Svg><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" />
    <path d="M6 16c.5-2 5.5-2 6 0M14 9h4M14 12h4M14 15h3" /></Svg>
);
export const StudentCardIcon = () => (
  <Svg><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="8.5" cy="11" r="1.8" />
    <path d="M6 16c.4-1.7 4.6-1.7 5 0M14 9.5h4M14 12.5h4M14 15.5h2" /></Svg>
);
export const CameraIcon = ({ size }: { size?: number }) => (
  <Svg {...(size ? { size } : {})}><path d="M4 8h3l1.5-2h7L17 8h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></Svg>
);
export const UploadIcon = () => (
  <Svg size={20}><path d="M12 16V5M7.5 9.5 12 5l4.5 4.5M5 19h14" /></Svg>
);
export const ClockIcon = () => (
  <Svg size={20}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></Svg>
);

/** Bandeira do Brasil em SVG (o emoji 🇧🇷 não é renderizado como bandeira no Windows). */
export const BrazilFlag = () => (
  <svg width="22" height="16" viewBox="0 0 22 16" aria-hidden="true" focusable="false">
    <rect width="22" height="16" rx="2" fill="#009c3b" />
    <path d="M11 2.2 20 8l-9 5.8L2 8z" fill="#ffdf00" />
    <circle cx="11" cy="8" r="3.2" fill="#002776" />
  </svg>
);

/** Ilustrações genéricas (silhueta) para orientar a posição da foto. */
export function FaceIllustration({ view }: { view: 'front' | 'left' | 'right' }) {
  const flip = view === 'right';
  return (
    <svg viewBox="0 0 100 110" width="96" height="106" aria-hidden="true" focusable="false"
      className={flip ? 'face flip' : 'face'}>
      <path d="M8 110c2-24 18-34 42-34s40 10 42 34z" fill="#c9c9c9" />
      {view === 'front' ? (
        <>
          <ellipse cx="50" cy="44" rx="20" ry="26" fill="#e6e6e6" stroke="#8a8a8a" strokeWidth="2" />
          <path d="M28 40c0-20 12-28 22-28s22 8 22 28c-6-10-14-14-22-14s-16 4-22 14z" fill="#9a9a9a" />
        </>
      ) : (
        <>
          <path d="M34 22c18-8 38 0 38 22 0 4 3 6 5 8-2 2-5 2-5 5 0 14-10 22-22 22-14 0-20-12-20-26 0-14 0-22 4-31z"
            fill="#e6e6e6" stroke="#8a8a8a" strokeWidth="2" />
          <path d="M30 40c0-18 12-28 26-26 12 2 16 10 14 18-8-8-22-8-40 8z" fill="#9a9a9a" />
        </>
      )}
    </svg>
  );
}
