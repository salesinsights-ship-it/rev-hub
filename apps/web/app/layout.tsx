import type { ReactNode } from 'react';
import { THEME_SCRIPT } from '@/components/theme';
import './globals.css';

// Icons (favicon.ico, icon.png, apple-icon.png) and manifest.ts are picked up from this folder by Next.
export const metadata = {
  title: 'Rev Hub', applicationName: 'Rev Hub', robots: { index: false, follow: false },
  // Name under the icon when someone adds the site to a phone's home screen.
  appleWebApp: { title: 'Rev Hub', capable: true, statusBarStyle: 'default' as const },
};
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
