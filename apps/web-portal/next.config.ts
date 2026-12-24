import type { NextConfig } from "next";

const API_INTERNAL_URL = process.env.API_INTERNAL_URL || "http://127.0.0.1:4000";

const nextConfig: NextConfig = {
  transpilePackages: ["@xingmai/shared-types"],
  async rewrites() {
    return [
      {
        source: "/api/:path*",
        destination: `${API_INTERNAL_URL}/api/:path*`,
      },
      {
        source: "/docs/:path*",
        destination: `${API_INTERNAL_URL}/docs/:path*`,
      },
      {
        source: "/docs",
        destination: `${API_INTERNAL_URL}/docs`,
      },
    ];
  },
};

export default nextConfig;
