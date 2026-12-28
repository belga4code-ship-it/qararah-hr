import type { NextConfig } from "next";
import { execFileSync } from "node:child_process";

function getBuildCommit() {
  const renderCommit = process.env.RENDER_GIT_COMMIT;
  if (renderCommit && /^[a-f0-9]{40}$/i.test(renderCommit)) return renderCommit;
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

const nextConfig: NextConfig = {
  env: { QARARAH_BUILD_COMMIT: getBuildCommit() },
  serverExternalPackages: ["@whiskeysockets/baileys", "pdfkit"],
  /* config options here */
  experimental: {
    agentUpgrade: "security",
    proxyClientMaxBodySize: "21mb",
  },
  cacheComponents: true,
  partialPrefetching: true,
  allowedDevOrigins: ["192.168.188.101", "192.168.8.117"],
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
