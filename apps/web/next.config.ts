import { fileURLToPath } from 'node:url';
import type { NextConfig } from 'next';

// The browser only ever talks to this Next.js origin. /api/* is proxied to the
// NestJS API, so the session cookie is first-party and provider keys stay on the server.
const apiOrigin = process.env['API_ORIGIN'] ?? 'http://127.0.0.1:4000';

const config: NextConfig = {
  // Browser tests and recordings build into a folder of their own; see scripts/e2e.mjs.
  distDir: process.env['NEXT_DIST_DIR'] ?? '.next',
  reactStrictMode: true,
  poweredByHeader: false,
  devIndicators: false,
  // Do not write AGENTS.md files into the repository during dev/build.
  agentRules: false,
  // The container needs only the files that the server really uses; see Dockerfile.
  ...(process.env['NEXT_OUTPUT'] === 'standalone'
    ? {
        output: 'standalone' as const,
        outputFileTracingRoot: fileURLToPath(new URL('../..', import.meta.url)),
      }
    : {}),
  experimental: {
    agentUpgrade: false,
    // Next.js cuts a reply that is silent for 30 seconds. The API ends every turn after 60
    // seconds by itself, so it decides, and the visitor gets a proper message.
    proxyTimeout: 90_000,
  },
  // No page uses resized images, and the public address for them could fill a small host's memory.
  images: { unoptimized: true },
  transpilePackages: ['@careguide/shared'],
  async rewrites() {
    return [{ source: '/api/:path*', destination: `${apiOrigin}/api/:path*` }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
        ],
      },
    ];
  },
};

export default config;
