/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    outputFileTracingExcludes: {
      '*': ['./st/**/*'],
    },
  },
};

export default nextConfig;
