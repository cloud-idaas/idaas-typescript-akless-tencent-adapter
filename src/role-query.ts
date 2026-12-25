import {
  buildConfiguredUserAgent,
  type CacheOptions,
  ConfigException,
  CredentialException,
  DefaultHttpClient,
  type HttpClient,
  type HttpConfiguration,
  type IDaaSCredentialProvider,
  IDaaSCredentialProviderFactory,
  normalizeError,
  resolveTransportConfiguration,
  validateConfig,
  type ClientContext,
  type ResolvedTransportConfiguration,
  type Logger,
  PAM_SCOPE,
  endpointUrl,
  parseJson,
  record,
  required,
} from '@cloud-idaas/core-sdk';
import { interruptible } from './cancellation';

export interface AklessClientOptions {
  clientContext?: ClientContext;
  transportConfiguration?: ResolvedTransportConfiguration;
  developerApiEndpoint?: string;
  idaasInstanceId?: string;
  credentialProvider?: IDaaSCredentialProvider;
  httpClient?: HttpClient;
  httpConfiguration?: HttpConfiguration;
  logger?: Logger;
}
/** Caller-owned role query; structurally compatible with IDaaS PAM Client. */
export interface RoleCredentialSource {
  obtainAccessCredential(
    roleExternalId: string,
    adapterComponent?: string,
    durationSeconds?: number,
  ): Promise<CloudAccountRoleAccessCredential>;
}
/** Preserves wire fields; cloud SDK naming differences are handled at the adapter boundary. */
export interface CloudAccountRoleAccessCredential {
  accessCredentialExpiresAt?: number;
  alibabaCloudStsToken?: {
    accessKeyId?: string;
    accessKeySecret?: string;
    securityToken?: string;
    expiration?: string;
  };
  awsStsToken?: {
    accessKeyId?: string;
    secretAccessKey?: string;
    sessionToken?: string;
    expiration?: string;
  };
  tencentCloudStsToken?: {
    tmpSecretId?: string;
    tmpSecretKey?: string;
    token?: string;
    expiration?: string;
    expiredTime?: number;
  };
}
export function credentialString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim())
    throw new CredentialException(`Response is missing ${field}`, 'InvalidCredentialResponse');
  return value;
}
/** Copies only validated public wire fields so arbitrary JSON cannot cross the type boundary. */
function cloudAccessCredential(value: unknown): CloudAccountRoleAccessCredential {
  const input = record(value, 'cloudAccountRoleAccessCredential');
  const result: CloudAccountRoleAccessCredential = {};
  if (input.accessCredentialExpiresAt !== undefined) {
    if (
      typeof input.accessCredentialExpiresAt !== 'number' ||
      !Number.isFinite(input.accessCredentialExpiresAt)
    )
      throw new CredentialException(
        'accessCredentialExpiresAt has an invalid type',
        'InvalidCredentialResponse',
      );
    result.accessCredentialExpiresAt = input.accessCredentialExpiresAt;
  }
  const fields = {
    alibabaCloudStsToken: ['accessKeyId', 'accessKeySecret', 'securityToken', 'expiration'],
    awsStsToken: ['accessKeyId', 'secretAccessKey', 'sessionToken', 'expiration'],
    tencentCloudStsToken: ['tmpSecretId', 'tmpSecretKey', 'token', 'expiration'],
  } as const;
  for (const name of Object.keys(fields) as (keyof typeof fields)[]) {
    if (input[name] === undefined) continue;
    const token = record(input[name], name);
    const parsed: Record<string, string> = {};
    for (const field of fields[name]) {
      if (token[field] !== undefined) parsed[field] = credentialString(token[field], field);
    }
    result[name] = parsed;
  }
  if (result.tencentCloudStsToken && input.tencentCloudStsToken !== undefined) {
    const token = record(input.tencentCloudStsToken, 'tencentCloudStsToken');
    if (token.expiredTime !== undefined) {
      if (typeof token.expiredTime !== 'number' || !Number.isFinite(token.expiredTime))
        throw new CredentialException(
          'expiredTime has an invalid type',
          'InvalidCredentialResponse',
        );
      result.tencentCloudStsToken.expiredTime = token.expiredTime;
    }
  }
  if (!result.alibabaCloudStsToken && !result.awsStsToken && !result.tencentCloudStsToken)
    throw new CredentialException(
      'Response is missing cloud credentials',
      'InvalidCredentialResponse',
    );
  return result;
}

/** Adapter-local STS protocol; configuration and transport behavior come from Core. */
export class RoleCredentialQuery implements RoleCredentialSource {
  readonly failureMode?: CacheOptions['failureMode'];
  private readonly endpoint: string;
  private readonly instanceId: string;
  private readonly provider: IDaaSCredentialProvider;
  private readonly http: HttpClient;
  private readonly httpConfiguration?: HttpConfiguration;
  private closed = false;
  private activeRequests = 0;
  private transportReleased = false;
  private readonly stopped = new AbortController();
  constructor(private readonly options: AklessClientOptions = {}) {
    this.options = { ...options };
    const context =
      options.clientContext ??
      (!options.developerApiEndpoint || !options.idaasInstanceId || !options.credentialProvider
        ? IDaaSCredentialProviderFactory.getClientContext()
        : undefined);
    const defaults = context?.configuration;
    this.failureMode = defaults?.failureMode;
    const endpoint = options.developerApiEndpoint || defaults?.developerApiEndpoint;
    required(endpoint, 'developerApiEndpoint');
    const instance = options.idaasInstanceId || defaults?.idaasInstanceId;
    required(instance, 'idaasInstanceId');
    const url = endpointUrl(endpoint);
    if (url.protocol !== 'https:')
      throw new ConfigException('PAM Developer API endpoint must use HTTPS', 'InvalidEndpoint');
    this.endpoint = url.href.replace(/\/$/, '');
    this.instanceId = instance;
    if (!options.credentialProvider && context && instance !== defaults?.idaasInstanceId)
      throw new ConfigException(
        'An overridden instance requires an explicit credential provider',
        'InvalidCredentialProvider',
      );
    this.provider = options.credentialProvider || {
      async getCredential() {
        return (await context!.getCredentialProvider(PAM_SCOPE)).getCredential();
      },
      async getAccessToken() {
        return (await context!.getCredentialProvider(PAM_SCOPE)).getAccessToken();
      },
    };
    if (typeof this.provider.getAccessToken !== 'function')
      throw new ConfigException(
        'credentialProvider is missing getAccessToken',
        'InvalidCredentialProvider',
      );
    const transport = resolveTransportConfiguration({
      httpConfiguration: options.httpConfiguration,
      transportConfiguration: options.transportConfiguration,
      inherited: context?.transport,
      requireInherited: context != null,
      httpClient: options.httpClient,
    });
    if (defaults?.authnConfiguration.identityType === 'HUMAN')
      validateConfig(
        { ...defaults, httpConfiguration: transport.httpConfiguration },
        { httpClient: options.httpClient },
      );
    if (transport.proxy.mode === 'external' && !options.httpClient)
      throw new ConfigException(
        'Supply an HTTP client or independent HTTP configuration for PAM',
        'PamTransportConfigurationRequired',
      );
    // Preserve a borrowed client's defaults unless the caller supplied User-Agent settings.
    this.httpConfiguration = Object.entries(transport.httpConfiguration).some(
      ([key, value]) => key.startsWith('userAgent') && value !== undefined,
    )
      ? transport.httpConfiguration
      : undefined;
    this.http = options.httpClient || DefaultHttpClient.fromTransportConfiguration(transport);
  }
  private async request(
    path: string,
    query?: Record<string, unknown>,
    adapterComponent?: string,
  ): Promise<Record<string, unknown>> {
    if (this.closed) throw new ConfigException('Role query is closed', 'Closed');
    this.activeRequests++;
    try {
      const url = new URL(`${this.endpoint}/v2/${encodeURIComponent(this.instanceId)}${path}`);
      for (const [key, value] of Object.entries(query || {}))
        if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
      const userAgentOptions = { primaryComponent: adapterComponent };
      const coreTransport = this.http.send === DefaultHttpClient.prototype.send;
      const headers: Record<string, string> = {};
      if (!coreTransport) {
        headers['user-agent'] = buildConfiguredUserAgent(this.httpConfiguration, {
          ...userAgentOptions,
        });
      }
      {
        const token = await interruptible(
          this.provider.getAccessToken(),
          this.stopped.signal,
        ).catch((error) => {
          throw normalizeError(
            error,
            { category: 'unexpected', errorCode: 'PamRequestFailed' },
            { operation: 'token' },
          );
        });
        required(token, 'accessToken');
        headers.authorization = `Bearer ${token}`;
      }
      if (this.closed) throw new ConfigException('Role query is closed', 'Closed');
      const response = await interruptible(
        this.http.send({
          url: url.href,
          method: 'GET',
          signal: this.stopped.signal,
          headers,
          ...(coreTransport
            ? { userAgent: { ...userAgentOptions, configuration: this.httpConfiguration } }
            : {}),
        }),
        this.stopped.signal,
      );
      if (response.statusCode >= 500 && response.statusCode < 600) {
        try {
          const details = { httpStatus: response.statusCode };
          if (this.options.logger) this.options.logger.error('pam_http_server_error', details);
          else console.error('pam_http_server_error', details);
        } catch {
          /* Log observers must not replace the server error. */
        }
      }
      if (!response.body && response.statusCode >= 200 && response.statusCode < 300) return {};
      return record(parseJson(response));
    } catch (error) {
      throw normalizeError(
        error,
        { category: 'unexpected', errorCode: 'PamRequestFailed' },
        { operation: 'pam' },
      );
    } finally {
      this.activeRequests--;
      if (this.closed) this.releaseTransport();
    }
  }
  async obtainAccessCredential(
    roleExternalId: string,
    adapterComponent?: string,
    durationSeconds?: number,
  ): Promise<CloudAccountRoleAccessCredential> {
    required(roleExternalId, 'roleExternalId');
    if (adapterComponent != null && typeof adapterComponent !== 'string')
      throw new ConfigException(
        'adapterComponent must be a User-Agent string; pass durationSeconds as the third argument',
        'InvalidUserAgent',
      );
    validateDurationSeconds(durationSeconds);
    const body = await this.request(
      '/cloudAccountRoles/_/actions/obtainAccessCredential',
      { cloudAccountRoleExternalId: roleExternalId, durationSeconds },
      adapterComponent,
    );
    return cloudAccessCredential(body.cloudAccountRoleAccessCredential);
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopped.abort();
    this.releaseTransport();
  }
  private releaseTransport(): void {
    if (this.activeRequests || this.transportReleased || this.options.httpClient) return;
    this.transportReleased = true;
    if (this.http instanceof DefaultHttpClient) this.http.close();
  }
}

export function validateDurationSeconds(value: number | undefined): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 900 || value > 43200))
    throw new ConfigException(
      'durationSeconds must be an integer from 900 to 43200',
      'InvalidConfiguration',
    );
}
