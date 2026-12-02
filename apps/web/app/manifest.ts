import type { MetadataRoute } from 'next';

/** Name and icon used when the site is installed or added to a home screen. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Rev Hub',
    short_name: 'Rev Hub',
    description: "Suraasa's CRM",
    start_url: '/',
    display: 'standalone',
    background_color: '#F8FAFC',
    theme_color: '#0F172A',
    icons: [
      { src: '/icon.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/apple-icon.png', sizes: '180x180', type: 'image/png' },
    ],
  };
}
