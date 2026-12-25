# IDaaS Tencent Cloud Credentials Adapter

简体中文 | [English](README.md)

将 IDaaS PAM 临时凭证用于腾讯云 SDK 和 COS。

## 环境与安装

支持 Node.js 20、22、24，JavaScript CommonJS/ESM 以及 TypeScript 4.7 及以上版本。本 SDK 用于 Node.js，不用于浏览器。请以 npm registry 中的实际可用版本为准；评估尚未发布的版本时，使用提供的安装包归档。

当前适配器候选版本为尚未发布的 `0.1.2-beta.0`，依赖 Core `0.1.2-beta.0`。从 npm 安装 Core，并使用提供的归档安装当前候选版本。

```sh
npm install @cloud-idaas/core-sdk@0.1.2-beta.0 ./cloud-idaas-akless-tencent-adapter-0.1.2-beta.0.tgz
```

## 使用

Factory 的 `durationSeconds` 接受 900–43200 的整数秒数。省略时由 PAM 决定有效期，实际可请求的上限取决于目标角色。 使用默认值时调用 `createTencentCloudCredentialsProvider(roleId)`。PAM 可通过 `accessCredentialExpiresAt`、`tencentCloudStsToken.expiration`（ISO 时间戳）或 `tencentCloudStsToken.expiredTime`（Unix 秒）返回到期时间。多个字段同时存在时，Provider 使用最早的到期时间。

通过 CLOUD_IDAAS_CONFIG_PATH 或 ~/.cloud_idaas/client-config.json 配置 Core，提供 developerApiEndpoint 及已获 PAM 访问授权的身份，并替换示例标识。 将以下 ESM 示例保存为 `example.mjs`，通过 Node.js 运行。CommonJS 使用相同的具名导出和 `require`，异步调用放在 async 函数中。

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

## 集成说明

腾讯云 SDK 凭证接口使用 `createTencentCloudCredentialsProvider()`，COS 的 `getAuthorization` 选项使用 `createTencentCloudCOSCredentialsProvider()`。请另行安装应用需要的官方服务客户端。

无法获取凭证时，直接取凭证的方法会以 SDK 异常拒绝。COS 使用者可通过 `onError` 获取 SDK 诊断，失败也可能由服务客户端的错误处理通道返回。所有服务请求完成前保持提供者可用，随后调用各自的 `close()`。

配置支持 `roleExternalId`、`developerApiEndpoint`、`idaasInstanceId` 和 `credentialProvider`。`httpConfiguration.userAgent` 定制发往 IDaaS 的请求；云服务请求遵循其官方客户端配置。

## `0.1.2-beta.0` 错误处理与迁移

从 `@cloud-idaas/core-sdk` 导入 `classifyError(err)`，可识别凭据提供者或缓存包装的 SDK 异常。判断 HTTP 状态时请使用 `statusCode` 或异常类型（4xx 为 `ClientException`，5xx 为 `ServerException`）。`errorCode` 现在保留格式合法的服务端错误码，包括 SDK 未知的码。只有缺失或格式无效时才回退到 `HTTP_<status>`。排查问题时可提供 `requestId`，即使响应体为空或不是 JSON，也可从 `X-IDaaS-Request-Id` 等响应头提取。

POP 返回 HTTP 200，但响应中只有 `code: 401` 等错误信息且缺少预期业务数据时，SDK 会抛出 `ClientException`，其 `statusCode` 为 `401`。

同为 HTTP 500，`InvalidParameter.OverLimit` 符合 STS 限流重试条件，`UnauthorizedOperation` 属于 `auth_denied`，不重试。使用 COS 时可通过 `onError` 获取 SDK 异常。

### STS 刷新与回退

同一提供者的并发调用共享一轮 STS 刷新。仅首次获取或硬过期后遇限流时最多重试三次。等待时间取本地随机退避（依次为 150–300、300–600、550–1100 毫秒）与有效 `Retry-After` 的较大值。2 秒预算限制可安排的退避。延迟唤醒会消耗后续等待额度，已安排的重试仍可在 3500 毫秒软预算和调用期限内发起。从首次请求开始另计 3500 毫秒软预算，包含网络耗时与实际等待。若预计等待后预算将耗尽，或唤醒时预算已耗尽，则不再发起重试。已发出的请求超过 3500 毫秒才成功，结果仍可采用。

首次成功缓存凭据之前，获取失败不设本地冷却，仅有效的服务端等待期限会阻止下一次调用发起请求。普通续期失败会保留可用凭据，后台预取期间两种模式均可返回这些凭据。到达必须等待刷新的时间点后，默认的 `LENIENT` 在刷新失败或冷却期间允许回退。若希望此时收到异常，可将 `cache.failureMode` 设为 `STRICT`。两种模式均不返回过期凭据。

续期或过期后刷新失败时，本地冷却基准依次为 1、2、4、8、10 秒，之后维持 10 秒，每次另加 0–20% 随机抖动。限流或 HTTP 503 携带的有效 `Retry-After` 可将下次刷新推迟至多 60 秒，即使凭据过期仍生效。到期时仅清除一次此前的本地冷却。冷却期间仅允许回退或直接报错，不发送新请求。首个不受限的调用可立即刷新，失败后重新从 1 秒开始冷却。成功写入缓存后重置。

请避免在自定义 HTTP 客户端和注入的角色查询中叠加重试，以免放大请求量。

## 传输配置与继承

配置与 Builder 支持 `clientContext`、`transportConfiguration`、`httpConfiguration`。显式传入已初始化 Core 工厂的 `getClientContext()`，可继承该工厂的端点、Provider 和有效代理/TLS/超时。完整独立配置端点、实例及 Provider 时不读取全局工厂。

显式传输快照与原始 HTTP 配置互斥，显式配置优先于继承。继承的外部 HTTP 无法揭示路由时，须提供 `httpClient` 或独立 HTTP 配置，否则报 `PamTransportConfigurationRequired`。覆盖上下文实例时也须显式提供 Provider。代理与默认值规则统一由 Core 解析。STS 缓存继承所选上下文的失败策略，显式 `cache.failureMode` 可覆盖。错误保留来源类别、错误码及安全 context/cause；PAM 使用固定消息替代服务端自由描述。关闭只取消和释放自有请求/资源，注入资源由调用方管理。

## 依赖与迁移说明

适配器直接使用 Core 的 HTTP、有效配置与通用缓存能力，安装、运行及类型编译均不再要求 PAM Client。业务服务 SDK 仍由使用方另行安装。

保留构造器、Factory、Builder 和 `pamClient` 注入。`RoleCredentialSource` 是结构化查询接口，可传入已有 PAM Client，资源仍归调用方管理。注入查询源自行控制认证与传输，适配器的 HTTP 配置不会重新配置它；关闭适配器只结束自身等待，不关闭注入查询源。

Provider 不再继承 PAM Client 的 `CachedCloudCredentialProvider`。依赖该基类赋值、继承定制或 `instanceof` 身份的代码，须迁移到适配器公开的 Provider、配置类型和结构化查询接口。Builder 的具体类型也改由适配器持有，可使用 `ReturnType<typeof YourProvider.builder>`，避免继续引用 PAM 的 Builder 类型。常规 Provider 方法及云集成入口保持原有签名。

## 示例与支持

[examples](examples) 提供 CommonJS、ESM 和 TypeScript 示例。问题反馈请使用 [GitHub Issues](https://github.com/cloud-idaas/idaas-typescript-akless-tencent-adapter/issues)，开发说明见源码仓库的[贡献指南](https://github.com/cloud-idaas/idaas-typescript-akless-tencent-adapter/blob/master/CONTRIBUTING.md)。

## 许可证

[Apache License 2.0](LICENSE)。
