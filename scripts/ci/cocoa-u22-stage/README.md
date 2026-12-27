# Strict Cocoa WebKit U-22 runner

Run this evidence-only control inside the existing disposable PostgreSQL and exact Release test-host lifecycle. Give it an exact `8fe7086f416bfae5c5b4395066b9fc1faf40bad3` product checkout with its locked root packages installed and a fresh, existing scratch directory outside that checkout. The product tree is `8a1f3c1b47fb3530ac23fed50801b6c1065f065b`, shared with the tested #3835 checkout.

```sh
node scripts/ci/cocoa-u22-stage/run.mjs "$product" "$scratch"
```

Provide the loopback origin in `PLAYWRIGHT_BASE_URL` and the authorized disposable Session fixture in `COGLATAS_BROWSER_SMOKE_EMAIL` and `COGLATAS_BROWSER_SMOKE_PASSWORD`. The caller owns the database, host, frontend and backend artifact verification, and cleanup. The runner uses the existing Playwright install, with `PLAYWRIGHT_BROWSERS_PATH` supported for the owned browser cache. Runtime requires macOS and WebKit 27.2 revision 2370 from Playwright 1.64.1.

The runner stages the same strict journey and synthetic fixture assertions as the reviewed Windows evidence. It discovers exactly one case, selects the maintained `webkit-desktop` project, and runs once with one worker and zero retries. The product's console, uncaught page errors, authorization, conflict, and archive assertions all apply. Append `--discover` for offline configuration discovery. Discovery uses no browser, host or database and cannot qualify a runtime pass.

Use only `$scratch/cocoa-u22/staging-sanitized.json` and `$scratch/cocoa-u22/browser-sanitized.json` as upload inputs. The second file exists when the strict reporter ran. Restricted logs, traces, and failure captures can contain synthetic Session data and stay in the owned scratch directory.
