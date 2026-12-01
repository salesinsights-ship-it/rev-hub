/**
 * In production Caddy sends /api to the API. In development (or with PROXY_API=1, used by the CI browser tests)
 * Next forwards it, so cookies stay on one origin.
 */
const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
export default {
  // The server image (deploy/Dockerfile.web) uses a self-contained build. Elsewhere, including the Windows
  // setup, a normal build is used: the self-contained one needs extra Windows rights to create links.
  output: process.env.NEXT_STANDALONE === '1' ? 'standalone' : undefined,
  poweredByHeader: false,
  async rewrites() {
    return process.env.NODE_ENV === 'production' && process.env.PROXY_API !== '1' ? [] : [{ source: '/api/:path*', destination: `${api}/api/:path*` }];
  },
};
