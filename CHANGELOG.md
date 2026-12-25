# Changelog

## 0.1.2-beta.0 (Unreleased)

- Require an explicit route or HTTP client when a supplied client context lacks a transport snapshot.

- Use Core `0.1.2-beta.0` to preserve service error codes and request IDs. Migrate `HTTP_<status>` comparisons to `statusCode` or Core’s `classifyError(err)`. A POP HTTP 200 response with an embedded 401 and no payload now raises `ClientException` (401).
- Enable up to three shared STS retries only for throttling on first acquisition or after expiry. The 3500 ms retry budget does not cancel in-flight requests.
- Preserve usable credentials after ordinary renewal failures. Apply increasing cooldowns after renewal and post-expiry failures. Set `cache.failureMode` to `STRICT` to surface awaited refresh failures.
- For HTTP 500, `InvalidParameter.OverLimit` qualifies for STS retries.
- Respect hostname opt-out and User-Agent overrides when a caller supplies a DefaultHttpClient.
- Standardize User-Agent with the initiating SDK first, independent package versions, runtime and OS details, and a 512-byte header budget.
- Sanitize diagnostic labels and fall back safely for invalid overrides; keep shared Core token requests isolated from downstream components.

- Refresh locked dependencies and apply the Core dependency-audit policy in CI and release checks.

- Preserve selected context cache policy with caller-owned role query sources; explicit cache policy still takes precedence.
- Query role credentials directly through Core HTTP and cache APIs; remove the PAM Client runtime and type dependency.
- Preserve constructors, factories, builders, and caller-owned `pamClient` injection through a structural query interface.
- Migration: providers no longer extend PAM Client's `CachedCloudCredentialProvider`; do not rely on that base type or `instanceof`. Concrete builder types are independent as well; use the adapter's provider/option types and `ReturnType<typeof YourProvider.builder>`.
- Inherit the selected context's STS cache failure mode, with an explicit cache override taking precedence.
- Consume Core transport snapshots and explicit factory contexts through adapter builders; preserve classified errors and cancel owned SDK waits.
- Require Core `0.1.2-beta.0` for the new context and transport contracts.

## 0.1.1-beta.0 (Unreleased)

- Use Core SDK and PAM Client 0.1.1-beta.0.

## 0.1.0-beta.5

- Accept Tencent STS responses that provide only `expiredTime` (Unix seconds). When several expiration fields are present, use the earliest.
- Use PAM Client 0.1.0-beta.5 with Core SDK 0.1.0-beta.4 for STS credentials.

## 0.1.0-beta.4

- Support optional STS session duration in seconds. Omit it to keep the PAM default.

## 0.1.0-beta.3

- Include this adapter repository name and build version in PAM STS User-Agent headers.
- Use Core SDK and PAM SDK 0.1.0-beta.3.

## 0.1.0-beta.2

- Publish a maintenance prerelease with no API changes.

## 0.1.0-beta.1

- Support renewable credentials for the Tencent Cloud SDK and COS.
- Accept supported Tencent Cloud credential expiration formats and report retrieval failures consistently.
- Provide CommonJS/ESM packages, TypeScript declarations, and English/Chinese usage documentation.
