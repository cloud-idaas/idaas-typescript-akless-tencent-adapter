const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const core = require('@cloud-idaas/core-sdk');
const api = require('../src');
const Provider = api.IDaaSPamTencentCloudCredentialsProvider;
const quiet = { info() {}, warn() {}, error() {} };
function wire() {
  return {
    accessCredentialExpiresAt: Date.now() / 1000 + 3600,
    alibabaCloudStsToken: { accessKeyId: 'id', accessKeySecret: 'key', securityToken: 'session' },
    awsStsToken: { accessKeyId: 'id', secretAccessKey: 'key', sessionToken: 'session' },
    tencentCloudStsToken: { tmpSecretId: 'id', tmpSecretKey: 'key', token: 'session' },
  };
}
function options(send) {
  return {
    roleExternalId: 'role +/?',
    developerApiEndpoint: 'https://pam.example/prefix',
    idaasInstanceId: 'instance /?',
    credentialProvider: {
      async getAccessToken() {
        return 'fixture-token';
      },
    },
    httpClient: { send },
    logger: quiet,
    cache: { logger: quiet },
  };
}
function response(value = wire()) {
  return {
    statusCode: 200,
    headers: {},
    body: JSON.stringify({ cloudAccountRoleAccessCredential: value }),
  };
}
function create(send, overrides = {}) {
  return new Provider({ ...options(send), ...overrides });
}
describe('adapter-owned role queries', () => {
  it('runs the public package without loading PAM Client or declaring it as a dependency', () => {
    assert.equal(require('../package.json').dependencies['@cloud-idaas/pam-client-sdk'], undefined);
    const result = spawnSync(
      process.execPath,
      [
        '-e',
        `
      const Module = require('node:module');
      const load = Module._load;
      Module._load = function(name, ...args) {
        if (name.includes('pam-client-sdk')) throw new Error('PAM must not load');
        return load.call(this, name, ...args);
      };
      const api = require('./dist');
      if (typeof api.IDaaSPamTencentCloudCredentialsProvider !== 'function') throw new Error('Missing public provider');
    `,
      ],
      { cwd: path.join(__dirname, '..'), encoding: 'utf8' },
    );
    assert.equal(result.status, 0, result.stderr);
    for (const file of fs
      .readdirSync(path.join(__dirname, '../dist'))
      .filter((name) => /\.d\.(ts|mts)$/.test(name))) {
      assert.ok(
        !fs
          .readFileSync(path.join(__dirname, '../dist', file), 'utf8')
          .includes('@cloud-idaas/pam-client-sdk'),
      );
    }
  });
  it('encodes the fixed role protocol, sends the adapter identity and coalesces refreshes', async () => {
    let calls = 0;
    const provider = create(
      async (request) => {
        calls++;
        const url = new URL(request.url);
        assert.equal(
          url.pathname,
          '/prefix/v2/instance%20%2F%3F/cloudAccountRoles/_/actions/obtainAccessCredential',
        );
        assert.equal(url.searchParams.get('cloudAccountRoleExternalId'), 'role +/?');
        assert.equal(url.searchParams.get('durationSeconds'), '1800');
        assert.equal(request.method, 'GET');
        assert.equal(request.headers.authorization, 'Bearer fixture-token');
        assert.ok(
          request.headers['user-agent'].includes(
            require('../package.json').name.replace('@cloud-idaas/', 'idaas-typescript-') + '/',
          ),
        );
        assert.ok(!request.headers['user-agent'].includes('pam-client-sdk'));
        assert.ok(request.signal instanceof AbortSignal);
        return response();
      },
      { durationSeconds: 1800 },
    );
    try {
      const [first, second] = await Promise.all([
        provider.getCredentials(),
        provider.getCredentials(),
      ]);
      assert.equal(calls, 1);
      assert.notEqual(first, second);
      assert.equal(first.expiration, second.expiration);
    } finally {
      provider.close();
    }
  });
  for (const [name, body] of [
    ['missing cloud credentials', {}],
    ['invalid parent deadline', { ...wire(), accessCredentialExpiresAt: 'bad' }],
    ['invalid token field', { ...wire(), tencentCloudStsToken: { tmpSecretId: 123 } }],
    [
      'invalid cloud deadline',
      {
        ...wire(),
        tencentCloudStsToken: {
          ...wire().tencentCloudStsToken,
          expiration: '2030-02-30T00:00:00Z',
        },
      },
    ],
    ['missing deadlines', { tencentCloudStsToken: wire().tencentCloudStsToken }],
    ['expired credentials', { ...wire(), accessCredentialExpiresAt: Date.now() / 1000 - 5 }],
    [
      'invalid Tencent numeric deadline',
      { ...wire(), tencentCloudStsToken: { ...wire().tencentCloudStsToken, expiredTime: 'bad' } },
    ],
  ]) {
    it(`rejects ${name} from the default query`, async () => {
      const provider = create(async () => response(body));
      try {
        await assert.rejects(provider.getCredentials(), (error) => core.isIDaaSException(error));
      } finally {
        provider.close();
      }
    });
  }
  it('merges cold STS retries, keeps valid renewals and rescues only once on expiration', async () => {
    let now = Date.now(),
      calls = 0;
    const sleeps = [];
    const provider = create(
      async () => {
        calls++;
        if ([1, 2, 4, 5].includes(calls))
          return {
            statusCode: calls === 2 ? 500 : 400,
            headers: { 'X-IDaaS-Request-Id': 'reqpre_test' },
            body: JSON.stringify({
              Code: calls === 2 ? 'InvalidParameter.OverLimit' : 'Throttling.Api',
            }),
          };
        return response({ ...wire(), accessCredentialExpiresAt: (now + 10000) / 1000 });
      },
      {
        cache: {
          clock: () => now,
          monotonicClock: () => now,
          random: () => 0,
          logger: quiet,
          sleep: async (ms) => {
            sleeps.push(ms);
            now += ms;
          },
        },
      },
    );
    const wave = () => Promise.all(Array.from({ length: 50 }, () => provider.getCredentials()));
    try {
      const first = await wave();
      assert.equal(calls, 3);
      assert.deepEqual(sleeps, [150, 300]);
      now += 9500;
      assert.deepEqual(await wave(), first);
      assert.deepEqual(await wave(), first);
      assert.equal(calls, 4);
      now += 500;
      const rescued = await wave();
      assert.equal(calls, 6);
      assert.deepEqual(sleeps, [150, 300, 150]);
      assert(Date.parse(rescued[0].expiration) > now);
    } finally {
      provider.close();
    }
  });
  it('keeps wire diagnostics on a throttled response and respects Retry-After without nesting retries', async () => {
    let calls = 0;
    const provider = create(async () => {
      calls++;
      return {
        statusCode: 400,
        headers: { 'Retry-After': '3', 'X-IDaaS-Request-Id': 'reqdaily_pam' },
        body: JSON.stringify({ Code: 'Throttling.User', message: 'hidden detail' }),
      };
    });
    try {
      for (let i = 0; i < 2; i++)
        await assert.rejects(provider.getCredentials(), (err) => {
          assert.equal(err.errorCode, 'Throttling.User');
          assert.equal(err.requestId, 'reqdaily_pam');
          assert(core.isThrottlingError(err));
          assert(!JSON.stringify(err).includes('hidden detail'));
          return true;
        });
      assert.equal(calls, 1);
    } finally {
      provider.close();
    }
  });
  for (const statusCode of [400, 401, 403, 429, 500, 503]) {
    it(`preserves classified HTTP ${statusCode} without leaking server input`, async () => {
      const provider = create(
        async () => ({
          statusCode,
          headers: {},
          body: JSON.stringify({ code: 'FixtureError', message: 'secret-response-input' }),
        }),
        { cache: { logger: quiet, sleep: async () => {} } },
      );
      try {
        await assert.rejects(provider.getCredentials(), (error) => {
          assert.ok(core.isIDaaSException(error));
          assert.ok(!JSON.stringify(error).includes('secret-response-input'));
          assert.equal(error.statusCode, statusCode);
          assert.equal(error.errorCode, 'FixtureError');
          return true;
        });
      } finally {
        provider.close();
      }
    });
  }
  it('preserves HTTP error category and diagnostics through the cache', async () => {
    const provider = create(async () => {
      throw new core.HttpException('source-secret', 'ReadTimeOut', {
        context: { operation: 'pam', phase: 'read' },
      });
    });
    try {
      await assert.rejects(provider.getCredentials(), (error) => {
        assert.ok(error instanceof core.HttpException);
        assert.equal(error.errorCode, 'ReadTimeOut');
        assert.equal(error.context.phase, 'read');
        assert.ok(!error.message.includes('source-secret'));
        return true;
      });
    } finally {
      provider.close();
    }
  });
  it('survives logging observers and rejects malformed response JSON', async () => {
    for (const body of ['', 'not-json', '[]']) {
      const provider = create(async () => ({ statusCode: 503, headers: {}, body }), {
        logger: {
          ...quiet,
          error() {
            throw new Error('observer');
          },
        },
      });
      try {
        await assert.rejects(provider.getCredentials(), (error) => core.isIDaaSException(error));
      } finally {
        provider.close();
      }
    }
  });
  it('uses the complete builder without closing an injected query, HTTP, or identity provider', async () => {
    let closes = 0;
    const source = {
      async obtainAccessCredential() {
        return wire();
      },
      close() {
        closes++;
      },
    };
    const provider = Provider.builder()
      .roleExternalId('role')
      .durationSeconds(900)
      .developerApiEndpoint('https://unused.example')
      .idaasInstanceId('instance')
      .credentialProvider({
        async getAccessToken() {
          throw new Error('unexpected');
        },
        close() {
          closes++;
        },
      })
      .httpClient({
        async send() {
          throw new Error('unexpected');
        },
        close() {
          closes++;
        },
      })
      .pamClient(source)
      .cacheOptions({ logger: quiet })
      .build();
    await provider.getCredentials();
    provider.close();
    provider.close();
    assert.equal(closes, 0);
    await assert.rejects(provider.getCredentials(), { errorCode: 'Closed' });
  });
  it('aborts an owned request and detaches both coalesced callers before a late result', async () => {
    let finish;
    let started;
    const ready = new Promise((resolve) => {
      started = resolve;
    });
    let signal;
    let closes = 0;
    const opts = options((request) => {
      signal = request.signal;
      started();
      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    opts.httpClient.close = () => {
      closes++;
    };
    const provider = new Provider(opts);
    const first = assert.rejects(provider.getCredentials(), { errorCode: 'Closed' });
    const second = assert.rejects(provider.getCredentials(), { errorCode: 'Closed' });
    await ready;
    provider.close();
    assert.equal(signal.aborted, true);
    await Promise.all([first, second]);
    finish(response());
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(closes, 0);
    await assert.rejects(provider.getCredentials(), { errorCode: 'Closed' });
  });
  it('detaches a non-cancellable injected query without waiting for or closing it', async () => {
    let finish, signalStarted;
    const started = new Promise((resolve) => {
      signalStarted = resolve;
    });
    let closes = 0;
    const provider = new Provider({
      roleExternalId: 'role',
      pamClient: {
        obtainAccessCredential() {
          return new Promise((resolve) => {
            finish = resolve;
            signalStarted();
          });
        },
        close() {
          closes++;
        },
      },
    });
    const result = assert.rejects(provider.getCredentials(), { errorCode: 'Closed' });
    await started;
    provider.close();
    await result;
    finish(wire());
    assert.equal(closes, 0);
  });
  it('validates HTTPS and provider shape before consuming a Token', () => {
    assert.throws(
      () => create(async () => response(), { developerApiEndpoint: 'http://pam.example' }),
      { errorCode: 'InvalidEndpoint' },
    );
    assert.throws(() => create(async () => response(), { credentialProvider: {} }), {
      errorCode: 'InvalidCredentialProvider',
    });
  });
  it('rejects an overridden instance with an inherited provider', () => {
    const clientContext = {
      configuration: { idaasInstanceId: 'original', developerApiEndpoint: 'https://pam.example' },
    };
    assert.throws(
      () => new Provider({ roleExternalId: 'role', clientContext, idaasInstanceId: 'different' }),
      { errorCode: 'InvalidCredentialProvider' },
    );
  });
  it('inherits the selected context cache mode and honors an explicit override before hard expiration', async () => {
    for (const failureMode of [undefined, 'LENIENT']) {
      let now = Date.now();
      let calls = 0;
      const clientContext = {
        configuration: {
          idaasInstanceId: 'selected',
          developerApiEndpoint: 'https://pam.example',
          authnConfiguration: { authnMethod: 'CLIENT_SECRET_POST' },
          failureMode: 'STRICT',
        },
        transport: core.resolveTransportConfiguration({
          httpConfiguration: { useHttpsProxy: false },
        }),
        async getCredentialProvider(scope) {
          assert.equal(scope, core.PAM_SCOPE);
          return {
            async getAccessToken() {
              return 'token';
            },
          };
        },
      };
      const provider = new Provider({
        roleExternalId: 'role',
        clientContext,
        cache: { failureMode, clock: () => now, random: () => 0, logger: quiet },
        httpClient: {
          async send() {
            if (++calls > 1) throw new core.HttpException('Fixture outage', 'ReadTimeOut');
            return response({ ...wire(), accessCredentialExpiresAt: (now + 2000) / 1000 });
          },
        },
      });
      try {
        await provider.getCredentials();
        now += 1900;
        if (failureMode === undefined)
          await assert.rejects(provider.getCredentials(), { errorCode: 'ReadTimeOut' });
        else assert.ok((await provider.getCredentials()).expiration);
        now += 101;
        await assert.rejects(provider.getCredentials(), { errorCode: 'ReadTimeOut' });
      } finally {
        provider.close();
      }
    }
  });
  it('releases an owned transport only after its cancelled request has settled', async () => {
    const originalSend = core.DefaultHttpClient.prototype.send;
    const originalClose = core.DefaultHttpClient.prototype.close;
    let started;
    const ready = new Promise((resolve) => {
      started = resolve;
    });
    let closes = 0;
    let signal;
    core.DefaultHttpClient.prototype.send = function (request) {
      signal = request.signal;
      started();
      return new Promise(() => {});
    };
    core.DefaultHttpClient.prototype.close = function () {
      assert.equal(signal.aborted, true);
      closes++;
      originalClose.call(this);
    };
    let provider;
    try {
      const { httpClient: _unused, ...independent } = options(() => response());
      provider = new Provider(independent);
      const result = assert.rejects(provider.getCredentials(), { errorCode: 'Closed' });
      await ready;
      provider.close();
      assert.equal(signal.aborted, true);
      assert.equal(closes, 0);
      await result;
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(closes, 1);
      provider.close();
      assert.equal(closes, 1);
    } finally {
      provider?.close();
      core.DefaultHttpClient.prototype.send = originalSend;
      core.DefaultHttpClient.prototype.close = originalClose;
    }
  });
});
