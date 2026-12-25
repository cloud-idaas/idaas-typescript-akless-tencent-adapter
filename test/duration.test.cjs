const assert = require('node:assert/strict');
const {
  IDaaSPamAklessCredentialFactory: Factory,
  IDaaSPamTencentCloudCredentialsProvider,
} = require('@cloud-idaas/akless-tencent-adapter');

const adapterVersion = require('../package.json').version;

describe('Factory STS request contract', () => {
  it('validates Factory and Builder durations before resolving a PAM client', () => {
    for (const durationSeconds of [899, 43201, 900.5]) {
      assert.throws(
        () => Factory.createTencentCloudCredentialsProvider('role', { durationSeconds }),
        { errorCode: 'InvalidConfiguration' },
      );
      assert.throws(
        () =>
          IDaaSPamTencentCloudCredentialsProvider.builder()
            .roleExternalId('role')
            .durationSeconds(durationSeconds)
            .build(),
        { errorCode: 'InvalidConfiguration' },
      );
    }
  });
  it('forwards the Builder duration to an injected PAM client', async () => {
    const stop = new Error('test request');
    let args;
    const provider = IDaaSPamTencentCloudCredentialsProvider.builder()
      .roleExternalId('role')
      .durationSeconds(1800)
      .pamClient({
        async obtainAccessCredential(...received) {
          args = received;
          throw stop;
        },
      })
      .build();
    try {
      await assert.rejects(provider.getCredentials());
      assert.deepEqual(args, [
        'role',
        'idaas-typescript-akless-tencent-adapter/' + require('../package.json').version,
        1800,
      ]);
    } finally {
      provider.close();
    }
  });
  for (const seconds of [undefined, 900, 1800, 43200]) {
    it(`sends the expected duration and adapter User-Agent for ${seconds ?? 'default'}`, async () => {
      const requests = [];
      const options = {
        ...(seconds === undefined ? {} : { durationSeconds: seconds }),
        developerApiEndpoint: 'https://pam.example',
        idaasInstanceId: 'instance',
        credentialProvider: {
          async getAccessToken() {
            return 'example';
          },
        },
        httpClient: {
          async send(request) {
            requests.push(request);
            return {
              statusCode: 200,
              headers: {},
              body: JSON.stringify({
                cloudAccountRoleAccessCredential: {
                  accessCredentialExpiresAt: Math.floor(Date.now() / 1000) + 900,
                  tencentCloudStsToken: {
                    tmpSecretId: 'id',
                    tmpSecretKey: 'key',
                    token: 'session',
                  },
                },
              }),
            };
          },
        },
      };
      const provider =
        seconds === 43200
          ? Factory.createTencentCloudCredentialsProvider({ roleExternalId: 'role', ...options })
          : Factory.createTencentCloudCredentialsProvider('role', options);
      try {
        await provider.getCredential();
      } finally {
        provider.close();
      }
      const cos = Factory.createTencentCloudCOSCredentialsProvider('role', options);
      try {
        const snapshot = await new Promise((resolve) => cos({}, resolve));
        assert.equal(snapshot.SecurityToken, 'session');
      } finally {
        cos.close();
      }
      assert.equal(requests.length, 2);
      for (const request of requests) {
        const query = new URL(request.url).searchParams;
        assert.equal(query.get('cloudAccountRoleExternalId'), 'role');
        assert.equal(query.get('durationSeconds'), seconds?.toString() ?? null);
        const ua = request.headers['user-agent'];
        assert.ok(
          ua.startsWith(
            `idaas-typescript-akless-tencent-adapter/${adapterVersion} idaas-typescript-core-sdk/`,
          ),
          ua,
        );
        assert.ok(
          ua.includes(` Node.js/${process.versions.node} OS(${process.platform}; ${process.arch})`),
          ua,
        );
        assert.ok(Buffer.byteLength(ua, 'utf8') <= 512, ua);
      }
    });
  }
});

it('signs each concurrent COS request with the same snapshot as its security token', async () => {
  const COS = require('cos-nodejs-sdk-v5');
  const start = Date.now();
  let now = start;
  let calls = 0;
  let finishRefresh;
  const authorization = Factory.createTencentCloudCOSCredentialsProvider('role', {
    durationSeconds: 1800,
    cache: { clock: () => now, random: () => 0 },
    pamClient: {
      async obtainAccessCredential() {
        const generation = ++calls;
        if (generation === 2)
          await new Promise((resolve) => {
            finishRefresh = resolve;
          });
        return {
          tencentCloudStsToken: {
            tmpSecretId: 'id' + generation,
            tmpSecretKey: 'key' + generation,
            token: 'token' + generation,
            expiration: new Date(now + 900000).toISOString(),
          },
        };
      },
    },
  });
  const params = { Bucket: 'example-1250000000', Region: 'ap-guangzhou', Key: 'object' };
  function signed(generation) {
    // A separate COS client for each request exercises the shared provider across independent COS caches.
    const client = new COS({ getAuthorization: authorization });
    return new Promise((resolve, reject) =>
      client.getObjectUrl(params, (error, data) => {
        if (error) return reject(error);
        resolve(new URL(data.Url));
      }),
    ).then((url) => {
      const query = url.searchParams;
      const expected = COS.getAuthorization({
        ...params,
        SecretId: 'id' + generation,
        SecretKey: 'key' + generation,
        KeyTime: query.get('q-key-time'),
      });
      assert.equal(query.get('q-ak'), 'id' + generation);
      assert.equal(query.get('q-signature'), new URLSearchParams(expected).get('q-signature'));
      assert.equal(query.get('x-cos-security-token'), 'token' + generation);
    });
  }
  try {
    await signed(1);
    now = start + 600000;
    await signed(1);
    now = start + 720000;
    const waiting = [signed(2), signed(2)];
    finishRefresh();
    await Promise.all(waiting);
    assert.equal(calls, 2);
  } finally {
    authorization.close();
  }
});
