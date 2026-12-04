/**
 * Backend connectivity
 *
 * Browser code calls the backend directly at NEXT_PUBLIC_API_URL (CORS on the
 * backend is locked to this site's origin). This is required for SSE, because
 * long-lived streams should not be proxied through the frontend host.
 *
 * Optional proxy mode: set BACKEND_URL to rewrite same-origin /api/* requests
 * to the backend (REST only). In development it defaults to localhost:3001.
 * There is deliberately no localhost fallback in production builds.
 */
const isProd = process.env.NODE_ENV === 'production';
const backendUrl = (process.env.BACKEND_URL ?? (isProd ? '' : 'http://localhost:3001')).replace(/\/$/, '');

if (isProd && !backendUrl && !process.env.NEXT_PUBLIC_API_URL) {
  console.warn(
    '[innovation-os] Neither NEXT_PUBLIC_API_URL nor BACKEND_URL is set. ' +
      'The deployed frontend will not be able to reach the backend.'
  );
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  transpilePackages: ['@innovationos/shared'],
  async rewrites() {
    if (!backendUrl) return [];
    return [
      {
        source: '/api/:path*',
        destination: `${backendUrl}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
