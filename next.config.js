/** @type {import('next').NextConfig} */
const nextConfig = {
  // Application Android : les pages sont exportées en fichiers, inclus dans l'application.
  ...(process.env.APP_ANDROID === "1" && { output: "export" }),
};

module.exports = nextConfig;
