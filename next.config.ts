import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  experimental: { proxyClientMaxBodySize: "65mb" },
  serverExternalPackages: ["argon2", "bullmq", "ioredis", "@prisma/client", "@prisma/adapter-pg"],
};

export default nextConfig;
