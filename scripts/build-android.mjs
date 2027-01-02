// Exporte les pages en fichiers et les copie dans le projet Android.
import { execSync } from "node:child_process";

const run = (command, env = {}) =>
  execSync(command, { stdio: "inherit", env: { ...process.env, ...env } });

run("npx next build", { APP_ANDROID: "1" });
run("npx cap sync android");
