/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // A second copy (check build, test stack) must not write into the folder of a running app.
  distDir: process.env.NEXT_DIST_DIR || '.next',
  transpilePackages: ['@leadmate/shared'],
  webpack: (config) => {
    config.resolve.extensionAlias = {
      '.js': ['.ts', '.tsx', '.js', '.jsx']
    };
    return config;
  },
  env: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1'
  }
};

module.exports = nextConfig;
