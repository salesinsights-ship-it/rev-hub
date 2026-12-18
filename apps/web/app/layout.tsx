import type { ReactNode } from 'react';
import { THEME_SCRIPT } from '@/components/theme';
// Inter is served from Rev Hub itself (no Google Fonts request): faster, works offline and behind strict networks.
import '@fontsource-variable/inter/opsz.css';
import './globals.css';
import './rev.css';

// Icons (favicon.ico, icon.png, apple-icon.png) and manifest.ts are picked up from this folder by Next.
export const metadata = {
  title: 'Rev Hub', applicationName: 'Rev Hub', robots: { index: false, follow: false },
  // Name under the icon when someone adds the site to a phone's home screen.
  appleWebApp: { title: 'Rev Hub', capable: true, statusBarStyle: 'default' as const },
};
export const viewport = {
  themeColor: [{ media: '(prefers-color-scheme: light)', color: '#F7F8FC' }, { media: '(prefers-color-scheme: dark)', color: '#0A0F1A' }],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    // data-theme is set by THEME_SCRIPT before React loads, so the server and browser markup differ on purpose there.
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
