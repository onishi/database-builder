import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      main: "./src/worker/index.ts",
      miniflare: {
        compatibilityDate: "2026-12-01",
        compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
        d1Databases: ["DB"],
        r2Buckets: ["FILES"],
        kvNamespaces: ["OAUTH_KV"],
        bindings: {
          MIGRATIONS: await readD1Migrations("./migrations"),
          APP_ORIGIN: "https://app.test",
          WAGAYA_ISSUER: "https://auth.test/api/auth",
          WAGAYA_CLIENT_ID: "test-client",
          WAGAYA_CLIENT_SECRET: "test-secret",
          OWNER_EMAIL: "owner@example.com",
        },
      },
    })),
  ],
  test: { include: ["test/**/*.test.ts"] },
});
