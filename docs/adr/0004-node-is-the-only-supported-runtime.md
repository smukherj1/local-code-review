# Node is the only supported runtime; Bun is the build tool

lcr is developed and bundled with Bun, but the published `dist/lcr.js` targets Node ≥ 24 only: it uses only Node built-in APIs, has a `#!/usr/bin/env node` shebang, and CI tests it under Node alone. Supporting Bun as a second runtime would double the test matrix for little gain, because `bunx` and `bun add -g` honour a `node` shebang and run the binary under Node anyway. Only `bunx --bun` forces Bun, and that is best-effort. A reader seeing a Bun-built project that never runs on Bun should know this is deliberate: it also means Bun-only modules such as `bun:sqlite` must not appear in runtime code.

## Considered Options

- **Node and Bun, with adapters for Bun-only APIs**: needs a second CI runtime and adapter code for every divergence, for users who would run under Node by default anyway.
- **Standalone binaries (`bun build --compile`)**: no Node dependency, but needs per-platform artifacts and a download step, which goes against plain `npx`.
