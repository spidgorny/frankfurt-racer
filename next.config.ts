import type { NextConfig } from "next";
const staticSite = process.env.NEXT_PUBLIC_STATIC_EXPORT === "true";
const config: NextConfig = {
  ...(staticSite ? { output: "export" as const, trailingSlash: true } : {}),
  basePath: process.env.NEXT_PUBLIC_BASE_PATH || "",
  poweredByHeader: false,
  ...(!staticSite ? { async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        { key: "X-Frame-Options", value: "DENY" }
      ]
    }];
  } } : {})
};
export default config;
