/**
 * The browser only ever talks to this website; /api requests are passed on to the API, so sign-in cookies stay on
 * one address. On a server of our own Caddy does that. Everywhere else Next does it: in development, with
 * PROXY_API=1 (the Windows setup and CI), and on Vercel, where API_INTERNAL_URL is the API project's address.
 */
if (process.env.VERCEL && !process.env.API_INTERNAL_URL) {
  throw new Error('Set API_INTERNAL_URL in this Vercel project to the address of the API project (see docs/vercel.md).');
}
const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
const proxy = process.env.NODE_ENV !== 'production' || process.env.PROXY_API === '1' || !!process.env.VERCEL;
export default {
  // The server image (deploy/Dockerfile.web) uses a self-contained build. Elsewhere, including the Windows
  // setup, a normal build is used: the self-contained one needs extra Windows rights to create links.
  output: process.env.NEXT_STANDALONE === '1' ? 'standalone' : undefined,
  poweredByHeader: false,
  // Security headers on every page (audit finding: none were set). The CSP is limited to rules that cannot break
  // Next's own scripts: no framing by other sites (clickjacking), no plugins, no <base> or form posts elsewhere.
  async headers() {
    return [{
      source: '/:path*',
      headers: [
        { key: 'Content-Security-Policy', value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=(), usb=()' },
        { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' },
      ],
    }];
  },
  async rewrites() {
    return proxy ? [{ source: '/api/:path*', destination: `${api.replace(/\/$/, '')}/api/:path*` }] : [];
  },
};
