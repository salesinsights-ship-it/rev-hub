/**
 * In production Caddy sends /api to the API. In development (or with PROXY_API=1, used by the CI browser tests)
 * Next forwards it, so cookies stay on one origin.
 */
const api = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
export default {
  output: 'standalone',
  poweredByHeader: false,
  async rewrites() {
    return process.env.NODE_ENV === 'production' && process.env.PROXY_API !== '1' ? [] : [{ source: '/api/:path*', destination: `${api}/api/:path*` }];
  },
};
