# Contributing

Thank you for helping improve Antigravity One-Click Relocalization. Contributions that make the relocalization process safer, more reliable, or easier to understand are welcome.

## Before you start

- Search existing issues and pull requests to avoid duplicating work.
- Open an issue before making a large behavioral or architectural change.
- Never commit credentials, cookies, tokens, personal paths, user data, or proprietary Antigravity application files.
- Submit only material you have permission to publish. Keep translations and documentation original or properly licensed.

## Development setup

The project supports Node.js 20 on Windows, Linux, and macOS.

1. Fork and clone the repository.
2. Create a focused branch from the default branch.
3. Install dependencies. Use the lockfile when one is present:

   ```shell
   npm ci # with package-lock.json or npm-shrinkwrap.json
   ```

   If the repository does not yet include a lockfile, use `npm install --no-audit --no-fund` instead.

4. Run the test suite:

   ```shell
   npm test
   ```

On Windows, also confirm that every committed PowerShell script parses successfully. The CI workflow performs this check automatically.

## Making changes

- Keep each pull request focused on one problem.
- Preserve the original Antigravity installation and user data. Scripts must fail safely and explain any action that changes files.
- Prefer platform-neutral Node.js code. Isolate platform-specific behavior and cover it with tests.
- Add or update tests for every behavioral change and regression fix.
- Update the README or files under `docs/` when commands, supported versions, or user-visible behavior change.
- Keep translation entries consistent in terminology, punctuation, placeholders, and capitalization. Do not alter variables, command names, URLs, or format tokens that must remain intact.

## Testing checklist

Before opening a pull request, verify:

- Dependency installation succeeds from a clean checkout (`npm ci` when a lockfile is present; otherwise `npm install --no-audit --no-fund`).
- `npm test` passes locally.
- PowerShell scripts, when changed, parse without syntax errors.
- No generated output, local backups, application binaries, logs, or secrets are included.
- The change works without requiring elevated privileges unless that requirement is documented and unavoidable.

## Pull requests

In the pull request description, include:

- What changed and why.
- The Antigravity version and operating system used for verification, when relevant.
- The exact tests performed and their results.
- Screenshots or concise before/after examples for user-visible changes.
- Any compatibility, rollback, or migration considerations.

By submitting a contribution, you agree that it may be distributed under the repository's license.
