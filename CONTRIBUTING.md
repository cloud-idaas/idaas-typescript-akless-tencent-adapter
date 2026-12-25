# Contributing

Use Node.js 24 for development and run commands from this repository root. The package's consumer compatibility is documented in [README.md](README.md).

## Development

The lockfile pins Core to the published npm package. Only run the following step when testing a matching local Core archive:

```sh
npm run bootstrap:deps -- /path/to/sdk-packages
```

```sh
npm ci --ignore-scripts
npm run verify
npm run build
```

Run `npm run audit:deps` to check locked dependencies against the CI and release policy: no runtime advisories and no high or critical development advisories.

Use `npm run format` to apply formatting. Check Markdown formatting and links for documentation-only changes; run relevant checks and tests for code changes.

## Local multi-repository validation

For coordinated SDK changes, check out this repository and `idaas-typescript-core-sdk` as sibling directories under one parent. Select upstream revisions matching the versions in `package.json`. With Node.js 24 and npm 11.21.1, run `npm run validate:repository` from this repository to build and check the target with its local upstreams. To check the full SDK workspace, place all six TypeScript SDK repositories under the same parent and run `npm run validate:workspace`. CI uses `npm run validate:ci` with the pinned upstream versions from the public npm registry.

## Standalone package validation

`npm run validate:repository` builds Core and this adapter in an isolated workspace, then validates a fresh consumer without PAM Client. It checks CommonJS/ESM entry points, TypeScript 4.7 with `skipLibCheck: false`, and Node.js 20/22/24. To check already-built Core and adapter archives, run `npm run validate:standalone -- /path/to/sdk-packages`. The archive directory must contain the exact versions declared in `package.json`.

## Pull requests

Explain the problem, user-visible behavior, compatibility impact, and validation performed. Use conventional commits such as `fix(http): improve request identification`. Follow [CODING_STANDARDS.md](CODING_STANDARDS.md), update both READMEs when usage changes, and keep [CHANGELOG.md](CHANGELOG.md) focused on release-relevant changes. Never include real credentials or customer configuration.

## Releases

See [RELEASE.md](RELEASE.md). A matching version tag starts automatic verification and publication; create or push release tags only when a release is intended.
