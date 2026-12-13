# Contributing

Thank you for your interest in contributing to `factorio-achievement-fix`!

## Development Setup

Requires Node.js 20 or newer.

```bash
npm ci --ignore-scripts
npm test
```

## Reporting Save Format Changes

If a new Factorio release changes the `level.dat` binary layout and `fix.mjs` reports `PF structure not found` or `unexpected flag value`, please open a bug report with:

- Your exact Factorio version (and whether Space Age is enabled)
- Node.js version and operating system
- The full terminal output of `node fix.mjs <SaveName> --check`

## Pull Requests

1. Keep changes focused and well-scoped.
2. Add or update tests in `tests/fix.test.mjs` for any behavioral changes.
3. Ensure `node --check fix.mjs`, `npm test`, and `npm audit --audit-level=moderate` pass locally.
4. Preserve the non-destructive guarantee: the original save `.zip` must never be modified.
