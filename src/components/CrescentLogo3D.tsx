import React, { useEffect, useState } from 'react';

const LOGO_WEBP_SRC =
  '/assets/aistudio/WhatsApp_Image_2026-08-31_at_21.12.51-removebg-preview_03f64547.webp';
const LOGO_PNG_SRC =
  '/assets/aistudio/WhatsApp_Image_2026-08-31_at_21.12.51-removebg-preview_03f64547.png';

interface CrescentLogo3DProps {
  size?: 'hero' | 'md' | 'sm';
  interactive?: boolean;
  spin3D?: boolean;
  className?: string;
}

export const CrescentLogo3D: React.FC<CrescentLogo3DProps> = ({
  size = 'hero',
  interactive = true,
  spin3D,
  className = '',
}) => {
  const [tilt, setTilt] = useState({ rx: 0, ry: 0 });
  const [imgError, setImgError] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [isDesktopViewport, setIsDesktopViewport] = useState(false);

  const shouldSpin = spin3D ?? size === 'hero';

  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const desktopMq = window.matchMedia('(min-width: 768px) and (pointer: fine)');
    setReducedMotion(mq.matches);
    setIsDesktopViewport(desktopMq.matches);

    const onMotionChange = (e: MediaQueryListEvent) => setReducedMotion(e.matches);
    const onDesktopChange = (e: MediaQueryListEvent) => setIsDesktopViewport(e.matches);
    mq.addEventListener('change', onMotionChange);
    desktopMq.addEventListener('change', onDesktopChange);
    return () => {
      mq.removeEventListener('change', onMotionChange);
      desktopMq.removeEventListener('change', onDesktopChange);
    };
  }, []);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!interactive || reducedMotion || !isDesktopViewport) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const cx = (e.clientX - rect.left) / rect.width - 0.5;
    const cy = (e.clientY - rect.top) / rect.height - 0.5;
    setTilt({
      rx: Number((-cy * 14).toFixed(2)),
      ry: Number((cx * 16).toFixed(2)),
    });
  };

  const handleMouseLeave = () => {
    if (!interactive || !isDesktopViewport) return;
    setTilt({ rx: 0, ry: 0 });
  };

  const sizeClasses =
    size === 'hero'
      ? 'w-[280px] sm:w-[390px] md:w-[480px] lg:w-[540px]'
      : size === 'md'
        ? 'w-[180px] sm:w-[220px]'
        : 'w-[116px] sm:w-[132px]';

  if (imgError) {
    return (
      <span
        className={`font-display italic tracking-wide text-white select-none ${
          size === 'hero' ? 'text-6xl sm:text-7xl' : size === 'md' ? 'text-4xl' : 'text-2xl'
        } ${className}`}
      >
        crescent
      </span>
    );
  }

  const animateFloat = interactive && !reducedMotion;
  const animateSpin = shouldSpin && !reducedMotion;
  const showDepthLayers = size === 'hero' && !reducedMotion;

  return (
    <div
      onMouseMove={handleMouseMove}
      onMouseLeave={handleMouseLeave}
      className={`relative select-none ${sizeClasses} ${className}`}
      style={{ perspective: '1200px' }}
    >
      {/* Outer interactive tilt + float frame (pure GPU transform) */}
      <div
        className={animateFloat ? 'crescent-float-3d' : undefined}
        style={
          interactive && isDesktopViewport && (tilt.rx !== 0 || tilt.ry !== 0)
            ? {
                transformStyle: 'preserve-3d',
                transform: `rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`,
                transition: 'transform 220ms cubic-bezier(0.16, 1, 0.3, 1)',
              }
            : { transformStyle: 'preserve-3d' }
        }
      >
        {/* Continuous 3D Y-axis turntable turning on itself */}
        <div
          className={`relative ${animateSpin ? 'crescent-spin-3d' : ''}`}
          style={{ transformStyle: 'preserve-3d' }}
        >
          {/* Depth slices for sculptural thickness (reuses cached WebP) */}
          {showDepthLayers &&
            [-5, -2.5, 2.5, 5].map((zOffset) => (
              <picture key={zOffset}>
                <source srcSet={LOGO_WEBP_SRC} type="image/webp" />
                <img
                  src={LOGO_PNG_SRC}
                  alt=""
                  width={666}
                  height={375}
                  decoding="async"
                  aria-hidden="true"
                  className="crescent-logo-silver pointer-events-none absolute inset-0 h-auto w-full opacity-25 select-none"
                  style={{
                    transform: `translateZ(${zOffset}px)`,
                    backfaceVisibility: 'visible',
                  }}
                  onError={() => setImgError(true)}
                />
              </picture>
            ))}

          {/* Primary Sculpted Silver CRESCENT Mark */}
          <picture>
            <source srcSet={LOGO_WEBP_SRC} type="image/webp" />
            <img
              src={LOGO_PNG_SRC}
              alt="CRESCENT"
              width={666}
              height={375}
              decoding={size === 'hero' ? 'sync' : 'async'}
              loading={size === 'sm' ? 'lazy' : 'eager'}
              fetchPriority={size === 'hero' ? 'high' : 'auto'}
              className="crescent-logo-silver relative z-10 h-auto w-full object-contain drop-shadow-[0_10px_22px_rgba(255,255,255,0.16)]"
              style={
                showDepthLayers
                  ? {
                      transform: 'translateZ(6px)',
                      backfaceVisibility: 'visible',
                    }
                  : undefined
              }
              onError={() => setImgError(true)}
            />
          </picture>
        </div>
      </div>
    </div>
  );
};
