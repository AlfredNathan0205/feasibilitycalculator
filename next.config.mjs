/** @type {import('next').NextConfig} */
const nextConfig = {
  // Self-contained server output for the Azure container image (ignored by Vercel).
  output: "standalone",
  // Browser hardening for every response. A full Content-Security-Policy is
  // not set because Next.js relies on inline scripts; frame-ancestors still
  // stops the app being embedded in another site (clickjacking).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          // Pre-approval revoke links carry a token in the URL: never send it to other sites.
          { key: "Referrer-Policy", value: "same-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains",
          },
        ],
      },
    ];
  },
  webpack(config) {
    // The rest of this package uses explicit .js extensions on relative
    // imports (required by Node's native ESM resolver when scripts are run
    // directly via tsx/node, e.g. the seed scripts and engine CLIs).
    // Webpack, unlike tsc/tsx, treats an explicit ".js" extension as literal
    // and won't fall back to resolving the actual ".ts"/".tsx" file unless
    // told to — this tells it to.
    config.resolve.extensionAlias = {
      ".js": [".js", ".ts", ".tsx"],
    };
    return config;
  },
};

export default nextConfig;
