# Browser tests

Install Chromium once with `npx playwright install chromium`, then run:

```sh
npm run test:e2e -- tests/e2e/passkeys.spec.ts
```

By default, Playwright starts the development server on port 3000 with a
disposable SQLite directory (`MAILFLARE_TEST_STATE_PATH`) and refuses to reuse
an existing server. The account the tests sign in with is inserted by
`tests/e2e/local-account.mjs` into that file. The helper is not part of the
application and is not copied into the production image.

To explicitly select a running test instance, start it with the same state
directory and point Playwright at it:

```sh
export MAILFLARE_TEST_STATE_PATH="$(mktemp -d)"
APP_URL=http://localhost:3002 MAILFLARE_TEST_STATE_PATH="$MAILFLARE_TEST_STATE_PATH" npx vp dev --port 3002 --strictPort
PLAYWRIGHT_BASE_URL=http://localhost:3002 npm run test:e2e -- tests/e2e/passkeys.spec.ts
```

On a clean instance the suite calls `POST /api/setup/prepare` once before the
first test, so the schema exists before the local account helper writes rows.
The route applies the bundled migrations and must answer 200, or 403 when an
admin already exists.

The tests replace `admin@example.com` before and after each scenario, deleting
its passkeys, sessions, and other account data. Do not point them at an
installation containing data you want to keep. Avoid concurrent runs against
the same instance or test-output directory.

The tests use Chromium's virtual authenticator; no physical security key is
needed. They cover desktop and mobile web, not native mobile applications.
