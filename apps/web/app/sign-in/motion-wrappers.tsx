'use client';
import { motion } from 'framer-motion';
import type { ReactNode } from 'react';
import { MotionProvider, SURAASA_EASE, SURAASA_SPRING } from '@/components/motion';

export function SignInMotionRoot({ children }: { children: ReactNode }) {
  return <MotionProvider>{children}</MotionProvider>;
}

export function SignInPitchMotion({ children }: { children: ReactNode }) {
  return (
    <motion.div
      className="signin-pitch"
      initial={{ opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.36, ease: SURAASA_EASE }}
    >
      {children}
    </motion.div>
  );
}

export function SignInBoxMotion({ children }: { children: ReactNode }) {
  return (
    <motion.div
      className="signin-box"
      initial={{ opacity: 0, y: 12, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={SURAASA_SPRING}
    >
      {children}
    </motion.div>
  );
}
