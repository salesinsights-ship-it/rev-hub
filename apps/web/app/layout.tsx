import type { ReactNode } from 'react';
import { THEME_SCRIPT } from '@/components/theme';
import './globals.css';

// Icons (favicon.ico, icon.png, apple-icon.png) are picked up from this folder by Next.
export const metadata = { title: 'Suraasa CRM', robots: { index: false, follow: false } };
export const viewport = {
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#F8FAFC' }, { media: '(prefers-color-scheme: dark)', color: '#0A0F1A' }],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // data-theme is set by THEME_SCRIPT before React loads, so the server and browser markup differ on purpose there.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet" />
      </head>
      <body>{children}</body>
    </html>
  );
}
