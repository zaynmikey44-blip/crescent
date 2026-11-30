import React, { useEffect, useRef } from 'react';
import camoFabricTile from '../assets/images/camo_bw_fabric_tile_1795919896579.jpg';

interface Star {
  x: number;
  y: number;
  size: number;
  alpha: number;
  vy: number;
  vx: number;
  twinklePhase: number;
}

export const AtmosphericCanvas: React.FC<{ intensity?: 'high' | 'subtle' }> = ({
  intensity = 'high',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return;

    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const isNarrowMobile = window.innerWidth < 768;

    let width = (canvas.width = window.innerWidth);
    let height = (canvas.height = window.innerHeight);

    const starCount =
      intensity === 'high' ? (isNarrowMobile ? 36 : 85) : isNarrowMobile ? 22 : 45;

    const stars: Star[] = Array.from({ length: starCount }, () => ({
      x: Math.random() * width,
      y: Math.random() * height,
      size: Math.random() * 1.4 + 0.75,
      alpha: Math.random() * 0.5 + 0.14,
      vy: (Math.random() - 0.5) * 0.09,
      vx: (Math.random() - 0.5) * 0.06,
      twinklePhase: Math.random() * Math.PI * 2,
    }));

    let animId = 0;
    let frame = 0;
    let lastDrawTime = 0;
    const minFrameInterval = isNarrowMobile ? 42 : 33;

    const drawFrame = (advance: boolean) => {
      if (advance) frame += 0.028;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = '#ffffff';

      for (let i = 0; i < stars.length; i++) {
        const s = stars[i];
        if (advance && !prefersReducedMotion) {
          s.x += s.vx;
          s.y += s.vy;
          if (s.x < 0) s.x = width;
          else if (s.x > width) s.x = 0;
          if (s.y < 0) s.y = height;
          else if (s.y > height) s.y = 0;
        }
        const twinkle = prefersReducedMotion
          ? 1
          : 0.72 + 0.28 * Math.sin(frame + s.twinklePhase);
        ctx.globalAlpha = s.alpha * twinkle;
        ctx.fillRect(s.x, s.y, s.size, s.size);
      }
      ctx.globalAlpha = 1;
    };

    const tick = (now: number) => {
      if (document.hidden) {
        animId = 0;
        return;
      }
      if (now - lastDrawTime >= minFrameInterval) {
        lastDrawTime = now;
        drawFrame(true);
      }
      if (!prefersReducedMotion) {
        animId = window.requestAnimationFrame(tick);
      }
    };

    const startLoop = () => {
      if (prefersReducedMotion || document.hidden || animId) return;
      animId = window.requestAnimationFrame(tick);
    };

    const onVisibility = () => {
      if (document.hidden) {
        if (animId) {
          window.cancelAnimationFrame(animId);
          animId = 0;
        }
      } else {
        startLoop();
      }
    };

    let resizeTimer = 0;
    const onResize = () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        width = canvas.width = window.innerWidth;
        height = canvas.height = window.innerHeight;
        drawFrame(false);
      }, 150);
    };

    window.addEventListener('resize', onResize, { passive: true });
    document.addEventListener('visibilitychange', onVisibility);
    drawFrame(false);
    startLoop();

    return () => {
      window.clearTimeout(resizeTimer);
      window.removeEventListener('resize', onResize);
      document.removeEventListener('visibilitychange', onVisibility);
      if (animId) window.cancelAnimationFrame(animId);
    };
  }, [intensity]);

  const scrimOpacity = intensity === 'high' ? 0.56 : 0.64;

  return (
    <div
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden bg-[#060607]"
      aria-hidden="true"
    >
      {/* Authentic black-and-white military ripstop camouflage fabric tile */}
      <div
        className="crescent-camo-layer absolute inset-0"
        style={{
          backgroundImage: `url(${camoFabricTile})`,
          opacity: intensity === 'high' ? 0.72 : 0.62,
        }}
      />
      {/* Balanced dark contrast veil & radial framing vignette so UI stays crisp */}
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(ellipse 85% 70% at 50% 35%, rgba(6,6,8,${
            scrimOpacity - 0.14
          }) 0%, rgba(4,4,6,${scrimOpacity + 0.08}) 55%, rgba(0,0,0,0.88) 100%)`,
        }}
      />
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full opacity-75" />
      {/* Film grain texture */}
      <div className="crescent-grain absolute inset-0" />
    </div>
  );
};
