# Test OpenFeature flags with Playwright

This example renders one of two checkout headings based on the `new-checkout` feature flag. The app registers a
`TypedInMemoryProvider` before rendering. Each Playwright test passes `?new-checkout=on` or `?new-checkout=off` when
loading the page and checks the heading a user sees.

## Run the example

From this directory, install the dependencies and Chromium, then run the tests. Vite requires Node.js 20.19+ on
Node.js 20, or Node.js 22.12+.

```sh
npm ci
npx playwright install chromium
npm test
```

Playwright starts the dev server automatically. To try the flag in your browser, start the server with `npm run dev`
and open [the new checkout](http://127.0.0.1:4173/?new-checkout=on) or
[the standard checkout](http://127.0.0.1:4173/?new-checkout=off). With no query parameter, the example uses the off variant.

The URL parameter is a test input for this demo. Apps using a remote flag provider can adapt the tests by configuring
their provider to return the desired values in a test environment.
