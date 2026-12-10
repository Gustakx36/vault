/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false,
  poweredByHeader: false,
  serverExternalPackages: ['ws', 'bcryptjs', 'jsonwebtoken', '@prisma/client', 'undici'],
};

export default nextConfig;
