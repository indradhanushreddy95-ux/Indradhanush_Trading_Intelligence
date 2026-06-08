/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // The Composio SDK pulls in optional Node deps (e.g. pusher-js worker entry)
  // that webpack can safely externalize on the server.
  serverExternalPackages: ['@composio/core', '@composio/client', 'pusher-js'],
};

export default nextConfig;
