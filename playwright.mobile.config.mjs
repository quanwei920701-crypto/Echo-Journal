export default {
  testDir: "./tests",
  testMatch: ["mobile-editor-simulator.spec.mjs", "report-responsive-simulator.spec.mjs"],
  timeout: 30_000,
  workers: 1,
  use: {
    channel: "msedge",
    headless: true,
    screenshot: "only-on-failure",
  },
  reporter: "line",
};
