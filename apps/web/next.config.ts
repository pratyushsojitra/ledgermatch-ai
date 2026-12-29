import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async rewrites() {
    const internalApi = process.env.INTERNAL_API_URL?.replace(/\/+$/, '');
    if (!internalApi) return [];
    const target = /^https?:\/\//i.test(internalApi) ? internalApi : `http://${internalApi}`;
    return [
      {
        source: '/api/backend-health',
        destination: `${target}/health`,
      },
      {
        source: '/v1/:path*',
        destination: `${target}/v1/:path*`,
      },
    ];
  },
  async headers() {
    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
