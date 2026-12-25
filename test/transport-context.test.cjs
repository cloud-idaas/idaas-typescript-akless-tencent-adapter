const assert = require('node:assert/strict');
const { resolveTransportConfiguration, HttpException } = require('@cloud-idaas/core-sdk');
const { IDaaSPamTencentCloudCredentialsProvider } = require('../src');

function context(external = false, error) {
  return {
    configuration: {
      idaasInstanceId: 'selected-instance',
      clientId: 'client',
      issuer: 'https://issuer.example',
      tokenEndpoint: 'https://issuer.example/token',
      developerApiEndpoint: 'https://pam.example',
      scope: 'resource|read',
      authnConfiguration: { authnMethod: 'CLIENT_SECRET_POST' },
    },
    transport: resolveTransportConfiguration({
      httpConfiguration: { useHttpsProxy: false },
      ...(external ? { httpClient: { send() {} } } : {}),
    }),
    getCredentialProvider: async (scope) => {
      assert.equal(scope, 'urn:cloud:idaas:pam|.all');
      return {
        getAccessToken: async () => {
          if (error) throw error;
          return 'token';
        },
      };
    },
  };
}
describe('shared transport context integration', () => {
  it('rejects a context without a frozen route before opening a connection', () => {
    for (const transport of [undefined, null]) {
      const incomplete = { ...context(), transport };
      assert.throws(
        () =>
          IDaaSPamTencentCloudCredentialsProvider.builder()
            .roleExternalId('role')
            .clientContext(incomplete)
            .httpConfiguration({ readTimeout: 3500 })
            .build(),
        { errorCode: 'PamTransportConfigurationRequired' },
      );
    }
  });
  it('uses the frozen route on timeout changes and isolates explicit proxy overrides', async () => {
    const { createServer } = require('node:http');
    const hits = [];
    const servers = [407, 502].map((status) => {
      const server = createServer();
      server.on('connect', (_request, socket) => {
        hits.push(status);
        socket.end(`HTTP/1.1 ${status} Refused\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
      });
      return server;
    });
    const previous = process.env.HTTPS_PROXY;
    const enabled = process.env.IDAAS_USE_HTTPS_PROXY;
    try {
      const [a, b] = await Promise.all(
        servers.map(async (server) => {
          await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
          const address = server.address();
          assert.ok(address && typeof address === 'object');
          return `http://127.0.0.1:${address.port}`;
        }),
      );
      assert.ok(a && b);
      process.env.IDAAS_USE_HTTPS_PROXY = 'true';
      process.env.HTTPS_PROXY = a;
      const transport = resolveTransportConfiguration();
      process.env.HTTPS_PROXY = b;
      const selected = { ...context(), transport };
      for (const expected of [407, 502, 407]) {
        const httpConfiguration =
          expected === 407 ? { readTimeout: 3500 } : { useHttpsProxy: true, httpsProxy: b };
        const consumer = IDaaSPamTencentCloudCredentialsProvider.builder()
          .roleExternalId('role')
          .clientContext(selected)
          .httpConfiguration(httpConfiguration)
          .build();
        try {
          await assert.rejects(consumer.getCredentials(), (error) => {
            assert.ok(error instanceof HttpException);
            assert.equal(error.context.proxyStatus, expected);
            return true;
          });
        } finally {
          consumer.close();
        }
      }
      assert.deepEqual(hits, [407, 502, 407]);
    } finally {
      if (previous === undefined) delete process.env.HTTPS_PROXY;
      else process.env.HTTPS_PROXY = previous;
      if (enabled === undefined) delete process.env.IDAAS_USE_HTTPS_PROXY;
      else process.env.IDAAS_USE_HTTPS_PROXY = enabled;
      await Promise.all(
        servers.map((server) => new Promise((resolve) => server.close(() => resolve()))),
      );
    }
  });
  it('supports both public role forms and completes COS callbacks on success and classified failure', async () => {
    const {
      createTencentCloudCredentialsProvider,
      createTencentCloudCOSCredentialsProvider,
    } = require('../src');
    const pamClient = {
      obtainAccessCredential: async () => ({
        accessCredentialExpiresAt: Date.now() / 1000 + 3600,
        tencentCloudStsToken: { tmpSecretId: 'ak', tmpSecretKey: 'secret', token: 'session' },
      }),
    };
    const provider = createTencentCloudCredentialsProvider('role', { pamClient });
    try {
      assert.equal((await provider.getCredential()).token, 'session');
    } finally {
      provider.close();
    }
    const authorization = createTencentCloudCOSCredentialsProvider({
      roleExternalId: 'role',
      pamClient,
    });
    try {
      assert.equal(
        (await new Promise((resolve) => authorization({}, resolve))).SecurityToken,
        'session',
      );
    } finally {
      authorization.close();
    }
    const errors = [];
    const failed = createTencentCloudCOSCredentialsProvider(
      'role',
      {
        pamClient: {
          obtainAccessCredential: async () => {
            throw new HttpException('private-input', 'ReadTimeOut');
          },
        },
      },
      (error) => {
        errors.push(error);
      },
    );
    try {
      assert.equal((await new Promise((resolve) => failed({}, resolve))).ExpiredTime, 0);
      assert.equal(errors[0].errorCode, 'ReadTimeOut');
    } finally {
      failed.close();
    }
    const malformed = createTencentCloudCredentialsProvider({
      roleExternalId: 'role',
      pamClient: { obtainAccessCredential: async () => ({}) },
    });
    try {
      await assert.rejects(malformed.getCredential(), { errorCode: 'InvalidCredentialResponse' });
    } finally {
      malformed.close();
    }
  });
  it('retains the selected factory context and coalesces role queries without closing borrowed HTTP', async () => {
    let calls = 0;
    let closes = 0;
    const selected = context();
    const http = {
      async send(request) {
        calls++;
        assert.ok(request.url.includes('/v2/selected-instance/'));
        assert.equal(request.headers.authorization, 'Bearer token');
        return {
          statusCode: 200,
          headers: {},
          body: JSON.stringify({
            cloudAccountRoleAccessCredential: {
              accessCredentialExpiresAt: Date.now() / 1000 + 3600,
              tencentCloudStsToken: { tmpSecretId: 'ak', tmpSecretKey: 'secret', token: 'session' },
            },
          }),
        };
      },
      close() {
        closes++;
      },
    };
    const provider = IDaaSPamTencentCloudCredentialsProvider.builder()
      .roleExternalId('role')
      .clientContext(selected)
      .httpClient(http)
      .build();
    try {
      const values = await Promise.all([provider.getCredentials(), provider.getCredentials()]);
      assert.equal(values.length, 2);
      assert.notEqual(values[0], values[1]);
      assert.equal(calls, 1);
    } finally {
      provider.close();
    }
    assert.equal(closes, 0);
  });
  it('requires an independent route for external contexts and preserves token errors through the cloud cache', async () => {
    assert.throws(
      () =>
        IDaaSPamTencentCloudCredentialsProvider.builder()
          .roleExternalId('role')
          .clientContext(context(true))
          .build(),
      { errorCode: 'PamTransportConfigurationRequired' },
    );
    const independent = IDaaSPamTencentCloudCredentialsProvider.builder()
      .roleExternalId('role')
      .clientContext(context(true))
      .httpConfiguration({ useHttpsProxy: false })
      .build();
    independent.close();
    const source = new HttpException('private-source-input', 'ReadTimeOut', {
      context: { operation: 'token', phase: 'read' },
    });
    const provider = IDaaSPamTencentCloudCredentialsProvider.builder()
      .roleExternalId('role')
      .clientContext(context(false, source))
      .build();
    try {
      await assert.rejects(provider.getCredentials(), (error) => {
        assert.ok(error instanceof HttpException);
        assert.equal(error.errorCode, 'ReadTimeOut');
        assert.equal(error.context.operation, 'token');
        assert.ok(!error.message.includes('private-source-input'));
        return true;
      });
    } finally {
      provider.close();
    }
  });
});
