import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const nextConfig: NextConfig = {
  serverExternalPackages: ["pdf-parse", "mammoth", "@techstark/opencv-js", "ffmpeg-static"],
  outputFileTracingIncludes: {
    "/api/cron/batches/uploads": ["./node_modules/ffmpeg-static/ffmpeg*"]
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "@tanstack/react-table", "react-day-picker"]
  },
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "*.fbcdn.net"
      },
      {
        protocol: "https",
        hostname: "*.cdninstagram.com"
      }
    ]
  }
};

const withNextIntl = createNextIntlPlugin();

export default withNextIntl(nextConfig);
