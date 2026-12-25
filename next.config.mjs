/** @type {import('next').NextConfig} */
const proxyTarget = (process.env.API_PROXY_TARGET || "").trim().replace(/\/+$/, "");

const nextConfig = {
  async rewrites() {
    if (!proxyTarget) return [];
    return [
      {
        source: "/api/:path*",
        destination: `${proxyTarget}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
