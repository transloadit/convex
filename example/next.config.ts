import type { NextConfig } from 'next'
import createNextIntlPlugin from 'next-intl/plugin'

const nextConfig: NextConfig = {
  reactStrictMode: true,
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Robots-Tag', value: 'noindex, nofollow, noarchive, noimageindex' },
          { key: 'Content-Security-Policy', value: "worker-src 'self'" },
        ],
      },
      {
        source: '/assets/transloadit-viewer/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "default-src 'none'; script-src 'self'; connect-src 'self'",
          },
        ],
      },
    ]
  },
  experimental: {
    externalDir: true,
  },
}

export default createNextIntlPlugin()(nextConfig)
