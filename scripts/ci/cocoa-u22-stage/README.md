# Strict Cocoa WebKit U-22 runner

Run this evidence-only control inside the existing disposable PostgreSQL and exact Release test-host lifecycle. The paired diagnostic pins landed integration `ca0fdc2ef1d940e959cd22d1be412c6c6994d586` and tree `d021e4cb55254704e53389ae0b99738eb4c56a7d`. The hosted job seals one product build, runs the two browser arms in fixed order, and verifies exact inventories and cleanup between the isolated database lifecycles.

```sh
node scripts/ci/cocoa-u22-stage/run.mjs "$product" "$scratch"
```

Provide the loopback origin in `PLAYWRIGHT_BASE_URL` and the authorized disposable Session fixture in `COGLATAS_BROWSER_SMOKE_EMAIL` and `COGLATAS_BROWSER_SMOKE_PASSWORD`. The caller owns the database, host, frontend and backend artifact verification, and cleanup. Runtime requires macOS. The repository-pinned arm uses Playwright 1.64.1 and WebKit 27.2 revision 2370. The prospective arm uses Playwright 1.66.1 and WebKit 27.2 revision 2413 in a separate scratch dependency graph and browser cache.

The runner stages the same strict journey and synthetic fixture assertions as the reviewed Windows evidence. It discovers exactly one case, selects the maintained `webkit-desktop` project, and runs once with one worker and zero retries. The product's console, uncaught page errors, authorization, conflict, and archive assertions all apply. Append `--discover` for offline configuration discovery. Discovery uses no browser, host or database and cannot qualify a runtime pass.

Use only `$scratch/cocoa-u22/staging-sanitized.json` and `$scratch/cocoa-u22/browser-sanitized.json` as upload inputs. The second file exists when the strict reporter ran. Restricted logs, traces, and failure captures can contain synthetic Session data and stay in the owned scratch directory.
