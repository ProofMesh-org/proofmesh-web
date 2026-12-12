import { useEffect, useRef } from 'react';
import qrSvg from '@/assets/qq-group-qr-standardized.svg?raw';

const VIEWBOX_WIDTH = 431;
const VIEWBOX_HEIGHT = 430;
const CENTER_X = 215.5;
const CENTER_Y = 215;
const CONVERGE_DURATION = 1400;

interface Particle {
  x: number;
  y: number;
  startX: number;
  startY: number;
  delay: number;
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

/** Community QR: visible at rest, converges once when partially in view. */
export function CommunityQr({ qqGroup }: { qqGroup: string }) {
  const stageRef = useRef<HTMLDivElement>(null);
  const artRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const stage = stageRef.current;
    const art = artRef.current;
    const svgHost = svgRef.current;
    const canvas = canvasRef.current;
    if (!stage || !art || !svgHost || !canvas) return;

    const particles: Particle[] = Array.from(
      svgHost.querySelectorAll<SVGCircleElement>('.dot'),
    ).map((dot, index) => {
      const x = Number(dot.getAttribute('cx')) || 0;
      const y = Number(dot.getAttribute('cy')) || 0;
      const angle = Math.atan2(y - CENTER_Y, x - CENTER_X);
      const distance = 45 + ((index * 37) % 100) * 0.65;
      return {
        x,
        y,
        startX: x + Math.cos(angle) * distance,
        startY: y + Math.sin(angle) * distance,
        delay: 0.02 + ((index * 53) % 100) * 0.0028,
      };
    });

    let progress = 0;
    let started = false;
    let complete = false;
    let startedAt = 0;
    let frame: number | null = null;

    const apply = (value: number) => {
      art.style.setProperty('--qr-progress', `${value * 100}%`);
    };

    const draw = (value: number) => {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!width || !height) return;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
      }
      const context = canvas.getContext('2d');
      if (!context) return;
      context.setTransform(ratio, 0, 0, ratio, 0, 0);
      context.clearRect(0, 0, width, height);
      if (value <= 0) return;

      const scaleX = width / VIEWBOX_WIDTH;
      const scaleY = height / VIEWBOX_HEIGHT;
      context.fillStyle =
        getComputedStyle(art).getPropertyValue('--qr-ink').trim() || '#182016';
      for (const particle of particles) {
        const local = clamp((value - particle.delay) / (1 - particle.delay), 0, 1);
        if (local <= 0) continue;
        const eased = 1 - Math.pow(1 - local, 3);
        const x = particle.startX + (particle.x - particle.startX) * eased;
        const y = particle.startY + (particle.y - particle.startY) * eased;
        context.globalAlpha = Math.min(1, local * 1.5);
        context.beginPath();
        context.arc(
          x * scaleX,
          y * scaleY,
          5.45 * scaleX * (0.45 + 0.55 * eased),
          0,
          Math.PI * 2,
        );
        context.fill();
      }
      context.globalAlpha = 1;
    };

    const resize =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => draw(progress));
    resize?.observe(art);
    const theme = new MutationObserver(() => draw(progress));
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    let observer: IntersectionObserver | null = null;

    const cleanupObservers = () => {
      observer?.disconnect();
      resize?.disconnect();
      theme.disconnect();
    };

    const stop = () => {
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
      }
    };

    const finish = () => {
      if (complete) return;
      complete = true;
      progress = 1;
      apply(1);
      draw(1);
      art.classList.add('qr-complete');
      stop();
      cleanupObservers();
    };

    const tick = (now: number) => {
      if (complete) return;
      const next = Math.min(1, (now - startedAt) / CONVERGE_DURATION);
      if (next > progress) {
        progress = next;
        apply(progress);
        draw(progress);
      }
      if (progress >= 1) {
        finish();
        return;
      }
      frame = requestAnimationFrame(tick);
    };

    const start = () => {
      if (started || complete) return;
      started = true;
      observer?.disconnect();
      observer = null;
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
      if (reduced) {
        finish();
        return;
      }
      art.classList.add('qr-converging');
      startedAt = performance.now();
      frame = requestAnimationFrame(tick);
    };

    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
    if (reduced) {
      finish();
      return () => stop();
    }

    if (typeof IntersectionObserver === 'undefined') {
      finish();
      return () => stop();
    }

    observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting && entry.intersectionRatio >= 0.25)) {
          start();
        }
      },
      { threshold: [0, 0.25, 0.6, 1] },
    );
    observer.observe(stage);

    return () => {
      stop();
      cleanupObservers();
    };
  }, []);

  return (
    <div className="qr" ref={stageRef} role="img" aria-label={`QQ 群 ${qqGroup} 二维码`}>
      <div className="qr-art" ref={artRef}>
        <div
          className="qr-svg"
          ref={svgRef}
          aria-hidden="true"
          dangerouslySetInnerHTML={{ __html: qrSvg }}
        />
        <canvas className="qr-canvas" ref={canvasRef} aria-hidden="true" />
      </div>
    </div>
  );
}
