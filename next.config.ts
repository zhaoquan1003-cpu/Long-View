import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["argon2", "bullmq", "ioredis", "@prisma/client", "@prisma/adapter-pg"],
};

export default nextConfig;
