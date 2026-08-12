const coreApi = process.env.CORE_API_URL || "http://127.0.0.1:4178";
const devDistDir = process.env.VIBEPORT_DEV_DIST_DIR || ".next-dev";
const buildDistDir = process.env.VIBEPORT_DIST_DIR || (process.env.NODE_ENV === "development" ? devDistDir : ".next");

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep development assets separate so a production build cannot corrupt a running preview.
  distDir: buildDistDir,
  // The local preview is opened through 127.0.0.1. Next 16 blocks dev assets
  // for that host unless it is explicitly allow-listed, which leaves the page
  // as static HTML and makes client buttons appear unresponsive.
  allowedDevOrigins: ["127.0.0.1", "localhost"],
  // The Next.js developer toolbar is English-only and must never appear as product UI.
  devIndicators: false,
  async rewrites() {
    return [
      { source: "/api/:path*", destination: `${coreApi}/api/:path*` },
      { source: "/v1/:path*", destination: `${coreApi}/v1/:path*` }
    ];
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" }
      ]
    }];
  },
  poweredByHeader: false
};

export default nextConfig;
