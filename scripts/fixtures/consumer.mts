import {
  IDaaSClientConfig,
  IDaaSCredentialProviderFactory,
  StaticClientSecretAssertionProvider,
  ClientContext,
  PluginCredentialProvider,
  ResolvedTransportConfiguration,
  DefaultHttpClient,
  HttpException,
  resolveTransportConfiguration,
  normalizeError,
  findErrorCause,
} from '@cloud-idaas/core-sdk';
import { IDaaSPamClient } from '@cloud-idaas/pam-client-sdk';
import { AlibabaOpenApiCredentialProvider } from '@cloud-idaas/core-alibabacloud-authentication-plugin';
import { createAlibabaCloudCredentialsProvider } from '@cloud-idaas/akless-alibabacloud-adapter';
import { createAwsCredentialsProvider } from '@cloud-idaas/akless-aws-adapter';
import { createTencentCloudCOSCredentialsProvider } from '@cloud-idaas/akless-tencent-adapter';
const config: IDaaSClientConfig = {
  idaasInstanceId: 'instance',
  clientId: 'client',
  issuer: 'https://example.test',
  tokenEndpoint: 'https://example.test/token',
  scope: 'resource|read',
  authnConfiguration: { authnMethod: 'CLIENT_SECRET_POST', clientSecretEnvVarName: 'SECRET' },
};
const factory: IDaaSCredentialProviderFactory = new IDaaSCredentialProviderFactory();
const assertion = new StaticClientSecretAssertionProvider('secret');
void [
  config,
  factory,
  assertion,
  IDaaSPamClient,
  AlibabaOpenApiCredentialProvider,
  createAlibabaCloudCredentialsProvider,
  createAwsCredentialsProvider,
  createTencentCloudCOSCredentialsProvider,
];

// @ts-expect-error Public types must reject invalid authentication enum values.
const invalid: IDaaSClientConfig = { ...config, authnConfiguration: { authnMethod: 'INVALID' } };
void invalid;

const { scope, ...missingScope } = config;
// @ts-expect-error scope is required; PAM permissions must not be expanded implicitly.
const scopeRequired: IDaaSClientConfig = missingScope;
void [scope, scopeRequired];
declare const pam: IDaaSPamClient;
const apiKey: Promise<string | null> = pam.getApiKey('id');
void apiKey;

// @ts-expect-error Deprecated PAM OAuth methods must not appear in CJS/ESM public declarations.
pam.fetchOAuthAuthenticationToken('provider');

export function checkTransportContracts(context: ClientContext): void {
  const transport: ResolvedTransportConfiguration = resolveTransportConfiguration({
    inherited: context.transport,
  });
  const http = DefaultHttpClient.fromTransportConfiguration(transport);
  const client = IDaaSPamClient.builder()
    .clientContext(context)
    .transportConfiguration(transport)
    .build();
  const aws = createAwsCredentialsProvider('role', {
    clientContext: context,
    transportConfiguration: transport,
  });
  const alibaba = createAlibabaCloudCredentialsProvider('role', {
    clientContext: context,
    httpConfiguration: { useHttpsProxy: false },
  });
  const tencent = createTencentCloudCOSCredentialsProvider('role', {
    clientContext: context,
    transportConfiguration: transport,
  });
  const error = normalizeError(
    new HttpException('Timeout', 'ReadTimeOut', { context: { operation: 'token', phase: 'read' } }),
    { category: 'unexpected', errorCode: 'UnexpectedError' },
  );
  findErrorCause(error, { category: 'http', errorCode: 'ReadTimeOut' });
  const legacy: PluginCredentialProvider = {
    getName: () => 'legacy',
    getToken: async (_configuration, _scope) => ({
      accessToken: 'token',
      tokenType: 'Bearer',
      expiresIn: 3600,
    }),
  };
  const current: PluginCredentialProvider = {
    getName: () => 'current',
    getToken: async (_configuration, _scope, call) => {
      const snapshot: ResolvedTransportConfiguration | undefined = call?.transport;
      void snapshot;
      return { accessToken: 'token', tokenType: 'Bearer', expiresIn: 3600 };
    },
  };
  // @ts-expect-error Context configuration is recursively readonly.
  context.configuration.authnConfiguration.authnMethod = 'OIDC';
  // @ts-expect-error Effective proxy routes are immutable.
  context.transport.proxy.mode = 'direct';
  void [legacy, current];
  client.close();
  http.close();
  aws.close();
  alibaba.close();
  tencent.close();
}

/** Existing PAM clients remain structurally assignable to each independent adapter. */
export function checkPamInjection(pam: IDaaSPamClient): void {
  const alibaba = createAlibabaCloudCredentialsProvider('role', { pamClient: pam });
  const aws = createAwsCredentialsProvider('role', { pamClient: pam });
  const tencent = createTencentCloudCOSCredentialsProvider('role', { pamClient: pam });
  void [alibaba, aws, tencent];
}
