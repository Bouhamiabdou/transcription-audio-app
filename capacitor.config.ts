import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "ma.bouhami.transcription",
  appName: "Transcription Audio",
  webDir: "out",
  backgroundColor: "#020617",
  plugins: { SystemBars: { style: "DARK" } },
};

export default config;
