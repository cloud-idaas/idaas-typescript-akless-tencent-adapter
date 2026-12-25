# IDaaS Tencent Cloud Credentials Adapter

[Simplified Chinese](README_zh.md) | English

Use IDaaS PAM temporary credentials with the Tencent Cloud SDK and COS.

## Requirements and installation

Supports Node.js 20, 22, and 24, JavaScript CommonJS/ESM, and TypeScript 4.7 or later. This is a Node.js SDK, not a browser SDK. Check your registry for available beta versions; use a provided package archive when evaluating an unreleased version.

The unreleased adapter candidate is `0.1.2-beta.0` and requires Core `0.1.2-beta.0`. Install Core from npm alongside the supplied archive:

```sh
npm install @cloud-idaas/core-sdk@0.1.2-beta.0 ./cloud-idaas-akless-tencent-adapter-0.1.2-beta.0.tgz
```

## Usage

The Factory accepts an optional integer `durationSeconds` from 900 to 43200. Omit it to use the PAM default. The target role can impose a lower maximum. For the default, call `createTencentCloudCredentialsProvider(roleId)`. PAM can return the expiration in `accessCredentialExpiresAt`, `tencentCloudStsToken.expiration` (ISO timestamp), or `tencentCloudStsToken.expiredTime` (Unix seconds). When multiple fields are present, the provider uses the earliest expiration.

Configure Core using CLOUD_IDAAS_CONFIG_PATH or ~/.cloud_idaas/client-config.json. Provide developerApiEndpoint and an identity authorized for PAM access. Replace example identifiers with your settings. Save the following ESM example as `example.mjs` and run it with Node.js. CommonJS uses the same named exports through `require`; asynchronous calls belong inside an async function.

```javascript
import { IDaaSCredentialProviderFactory } from '@cloud-idaas/core-sdk';
import {
  createTencentCloudCredentialsProvider,
  createTencentCloudCOSCredentialsProvider,
} from '@cloud-idaas/akless-tencent-adapter';

await IDaaSCredentialProviderFactory.init();
try {
  const credential = createTencentCloudCredentialsProvider('role-external-id', {
    durationSeconds: 1800,
  });
  try {
    await credential.getCredential();
    // Pass credential to new TencentClient({ credential, region: '...' }).
    const getAuthorization = createTencentCloudCOSCredentialsProvider('role-external-id', {
      durationSeconds: 1800,
    });
    try {
      // Pass getAuthorization to new COS({ getAuthorization }).
      // Await all COS requests before closing this callback's provider.
    } finally {
      getAuthorization.close();
    }
  } finally {
    credential.close();
  }
} finally {
  await IDaaSCredentialProviderFactory.close();
}
```

## Integration notes

Use `createTencentCloudCredentialsProvider()` for the Tencent Cloud SDK credential interface, or pass `createTencentCloudCOSCredentialsProvider()` to COS as `getAuthorization`. Install the official service client needed by your application separately.

Direct credential methods reject with SDK errors when credentials cannot be obtained. COS users can provide `onError` for SDK diagnostics; failures can also surface through the service client's error handling. Keep providers open until all service requests finish, then call their `close()` methods.

Configuration supports `roleExternalId`, `developerApiEndpoint`, `idaasInstanceId`, and `credentialProvider`. `httpConfiguration.userAgent` customizes requests to IDaaS; cloud-service requests follow their official client's configuration.

## Error handling in `0.1.2-beta.0`

Use `classifyError(err)` from `@cloud-idaas/core-sdk` to inspect SDK errors, including errors wrapped by a credential provider or cache. Use `statusCode` or the HTTP exception type for status checks (4xx `ClientException`, 5xx `ServerException`). The `errorCode` field now preserves valid service codes, including unfamiliar ones. `HTTP_<status>` is a fallback for missing or invalid codes. For troubleshooting, `requestId` can come from a response header such as `X-IDaaS-Request-Id` even when the body is empty or non-JSON.

A POP HTTP 200 response with `code: 401` and no expected payload raises `ClientException` with `statusCode: 401`.

For HTTP 500, `InvalidParameter.OverLimit` qualifies for STS retries. `UnauthorizedOperation` is `auth_denied` and skips retries. For COS, inspect the SDK error supplied to `onError`.

### STS refresh and fallback

Concurrent calls to the same provider share one STS refresh. The provider retries at most three times, only for throttling on first acquisition or after expiry. Each delay uses the longer of the local jittered wait (150–300, 300–600, then 550–1100 ms) and a valid `Retry-After`. The 2-second budget limits scheduled backoffs. A late wake-up counts against future waits. The scheduled retry still runs if the 3500 ms budget and caller deadline allow it. A separate 3500 ms soft budget starts at the first attempt and includes network time and actual waits. The provider skips the retry if the planned wait would exhaust the budget or if the budget is exhausted on waking. An in-flight request can succeed after 3500 ms.

Until a credential has been cached successfully, only a valid server delay can block a new attempt after failure. Ordinary renewal failures preserve usable credentials. Both modes can return them during background prefetch. Once a refresh must be awaited, the default `LENIENT` allows fallback on failure or during cooldown. Set `cache.failureMode` to `STRICT` to receive the error instead. Neither mode returns expired credentials.

After each failed renewal or post-expiry refresh, the local cooldown grows from 1 to 2, 4, 8 and finally 10 seconds, plus 0–20% jitter. A valid `Retry-After` on throttling or HTTP 503 can delay the next refresh for up to 60 seconds, even across expiry. Expiry clears the previous local cooldown once. During cooldown, calls use an allowed fallback or fail without sending another request. The first eligible call can refresh immediately. If it fails, cooldown starts at 1 second again. A successful cache update resets the delay.

Keep retries out of custom HTTP clients and injected role queries to avoid multiplying requests.

## Transport configuration and inheritance

Options and builders accept `clientContext`, `transportConfiguration`, and `httpConfiguration`. Capture an initialized Core factory's `getClientContext()` and pass it explicitly to retain that factory's endpoints, provider and effective proxy/TLS/timeouts. Fully specified standalone endpoint, instance and provider do not consult the global factory.

Explicit transport snapshots and raw HTTP configuration are mutually exclusive. Explicit configuration overrides inherited transport. An inherited external HTTP client cannot reveal its route: provide `httpClient` or independent HTTP configuration, otherwise construction fails with `PamTransportConfigurationRequired`. Overriding the context's instance also requires an explicit provider. All proxy/default rules are resolved by Core. STS caches inherit the selected context's failure mode unless `cache.failureMode` explicitly overrides it. Errors preserve their source category, code and safe context/cause; PAM uses fixed messages instead of server-provided descriptions. Close releases owned requests and resources while leaving injected sources open.

## Dependency and migration notes

The adapter uses Core directly for HTTP, effective configuration, and cache mechanics. PAM Client is optional and is not required to install, run, or type-check the adapter. Service SDKs remain separate dependencies.

Existing constructors, factories, builders, and `pamClient` injection remain available. `RoleCredentialSource` is the structural query interface; an existing PAM Client can be passed without transferring ownership. An injected query source controls its own authentication and transport. Adapter HTTP settings do not reconfigure it, and close stops waiting without closing the injected source.

Providers no longer extend PAM Client's `CachedCloudCredentialProvider`. Code assigning providers to that base type, extending it to customize adapters, or testing its `instanceof` identity must migrate to the adapter's public provider, options, and structural query interface. The concrete builder type also belongs to the adapter now; use `ReturnType<typeof YourProvider.builder>` instead of importing a PAM builder type. Ordinary provider methods and cloud integration entry points retain their signatures.

## Examples and support

See [examples](examples) for CommonJS, ESM, and TypeScript samples. Report issues through [GitHub Issues](https://github.com/cloud-idaas/idaas-typescript-akless-tencent-adapter/issues). Development instructions are in the repository's [contribution guide](https://github.com/cloud-idaas/idaas-typescript-akless-tencent-adapter/blob/master/CONTRIBUTING.md).

## License

[Apache License 2.0](LICENSE).
