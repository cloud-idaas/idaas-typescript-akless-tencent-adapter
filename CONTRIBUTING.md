# Contributing

Use Node.js 24 for development and run commands from this repository root. The package's consumer compatibility is documented in [README.md](README.md).

## Development

The checked-in lockfile requires matching Core and PAM package archives before installing development dependencies. Obtain archives for the versions declared in package.json, from published packages or a supplied SDK build, then stage them with:

```sh
npm run bootstrap:deps -- /path/to/sdk-packages
```

```sh
npm ci --ignore-scripts
npm run verify
npm run build
```

Use `npm run format` to apply formatting. Check Markdown formatting and links for documentation-only changes; run relevant checks and tests for code changes.

## Local multi-repository validation

For coordinated SDK changes, check out this repository, `idaas-typescript-core-sdk`, and `idaas-typescript-pam-client-sdk` as sibling directories under one parent. Select upstream revisions matching the versions in `package.json`. With Node.js 24 and npm 11.21.1, run `npm run validate:repository` from this repository to build and check the target with its local upstreams. To check the full SDK workspace, place all six TypeScript SDK repositories under the same parent and run `npm run validate:workspace`. CI uses `npm run validate:ci` with the pinned upstream versions from the public npm registry.

## Pull requests

Explain the problem, user-visible behavior, compatibility impact, and validation performed. Use conventional commits such as `fix(http): improve request identification`. Follow [CODING_STANDARDS.md](CODING_STANDARDS.md), update both READMEs when usage changes, and keep [CHANGELOG.md](CHANGELOG.md) focused on release-relevant changes. Never include real credentials or customer configuration.

## Releases

See [RELEASE.md](RELEASE.md). A matching version tag starts automatic verification and publication; create or push release tags only when a release is intended.
