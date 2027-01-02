# Offline Chromium journeys

Run from the web repository root with Node 22+, the web dependencies,
Playwright Core (tested with 1.58.2) and local Chrome or Chromium.
No package or browser downloads occur during a test.

```sh
node node_modules/vite/bin/vite.js build
node --test tests/browser/journeys.mjs
```

Skip the build if a current root-path build is available. To use an external
Playwright installation, set `PM_PLAYWRIGHT_CORE` to its package directory
(for example `../proofmesh-dashboard-ux/web/node_modules/playwright-core`).
`PM_CHROMIUM` selects a browser executable instead of the Chrome channel.
`PM_BROWSER_DIST` selects another build directory instead of `dist`.
Relative paths resolve from the current working directory.

Each case uses a fresh offline browser context and a fresh loopback
`mock/server.mjs`. Only bundled files and the mock's synthetic identities
are used. The suite covers startup with delayed or missing assets, disabled
JavaScript, and router failure, plus proof access and account changes, draft links,
unsaved edits during access changes, Agent revocation including a lost reply, and narrow
token login. It saves no screenshots, traces or browser profiles.
