# AGENTS.md
SCOPE: 流程只在 `<HOME>/.agents/AGENTS.md`。本文件只绑定 `aimkiray/meowsync` 的 `REPO_PROFILE`。

## 1. REPO_PROFILE
- REPO: `aimkiray/meowsync`
- BASE_BRANCH: `main`
- ALLOWED_PATHS: `src/`, `tests/`, `scripts/`, `package.json`, `package-lock.json`
- FAST_CHECK: `npm run typecheck`
- BAR: `npm run typecheck`、`npm test`、`npm run test:ui`、`npm run build`
- EXEC_NOTES: `package.json` overrides 把 `@vue/compiler-core` 的 `entities` 钉在 `6.0.1`（只收编译器这一支，不锁全树）。entities@7 在模块加载期调用 `atob`，在 vitest 0.34 + jsdom 环境下会无限递归；待 vitest 升级后此 pin 可摘除。
