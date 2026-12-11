'use client';
import { MotionConfig, animate, motion, useReducedMotion, type Transition } from 'framer-motion';
import { useEffect, useState, type ReactNode } from 'react';

export const SURAASA_EASE = [0.2, 0.8, 0.2, 1] as const;
export const SURAASA_TRANSITION: Transition = { duration: 0.22, ease: SURAASA_EASE };
export const SURAASA_SPRING: Transition = { type: 'spring', stiffness: 420, damping: 34, mass: 0.8 };

export function MotionProvider({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>;
}

/** Smooth page entrance on route change. */
export function PageMotion({ routeKey, children }: { routeKey: string; children: ReactNode }) {
  return (
    <motion.div
      key={routeKey}
      className="page-enter"
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={SURAASA_TRANSITION}
    >
      {children}
    </motion.div>
  );
}

/** Stagger container for KPI cards, dashboard grids, and report cards. */
export function StaggerGrid({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <motion.div
      className={className}
      initial="hidden"
      animate="show"
      variants={{
        hidden: {},
        show: { transition: { staggerChildren: 0.045, delayChildren: 0.02 } },
      }}
    >
      {children}
    </motion.div>
  );
}

export function StaggerItem({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <motion.div
      className={className}
      variants={{
        hidden: { opacity: 0, y: 10 },
        show: { opacity: 1, y: 0, transition: SURAASA_TRANSITION },
      }}
    >
      {children}
    </motion.div>
  );
}

/** Animated progress/distribution bar fill. */
export function AnimatedBar({ percent, className, style }: { percent: number; className?: string; style?: React.CSSProperties }) {
  const clamped = Math.max(0, Math.min(100, percent));
  return (
    <motion.span
      className={className}
      style={style}
      initial={{ width: 0 }}
      animate={{ width: `${clamped}%` }}
      transition={{ duration: 0.55, ease: SURAASA_EASE }}
    />
  );
}

/** Smooth numeric count-up for KPI values, respecting reduced motion. */
export function CountUp({ value, format }: { value: number; format?: (n: number) => string }) {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(value);

  useEffect(() => {
    if (reduced) { setShown(value); return; }
    const controls = animate(0, value, {
      duration: 0.55,
      ease: SURAASA_EASE,
      onUpdate: (latest) => setShown(Math.round(latest)),
    });
    return () => controls.stop();
  }, [value, reduced]);

  return <>{format ? format(shown) : shown.toLocaleString('en-IN')}</>;
}
