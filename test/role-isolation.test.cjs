const assert = require('node:assert/strict');
const { ClientException } = require('@cloud-idaas/core-sdk');
const { IDaaSPamTencentCloudCredentialsProvider: Provider } = require('../src');
const quiet = { info() {}, warn() {}, error() {} };
function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture() {
  let now = Date.now();
  let denied = false;
  let gate = Promise.resolve();
  let sourceCloses = 0;
  const calls = { a: 0, b: 0 };
  const entered = { a: deferred(), b: deferred() };
  const source = {
    async obtainAccessCredential(role) {
      assert.ok(role === 'a' || role === 'b');
      calls[role]++;
      entered[role].resolve();
      await gate;
      if (denied && role === 'b')
        throw new ClientException('Synthetic role denial', 'authorization_rule_disallowed', 403);
      const id = `${role}-${calls[role]}`;
      return {
        accessCredentialExpiresAt: (now + 3600000) / 1000,
        tencentCloudStsToken: {
          tmpSecretId: id,
          tmpSecretKey: 'synthetic-key',
          token: 'synthetic-session',
        },
      };
    },
    close() {
      sourceCloses++;
    },
  };
  const providers = ['a', 'b'].map(
    (roleExternalId) =>
      new Provider({
        roleExternalId,
        pamClient: source,
        cache: {
          clock: () => now,
          monotonicClock: () => now,
          random: () => 0,
          failureMode: 'STRICT',
          logger: quiet,
        },
      }),
  );
  return {
    providers,
    calls,
    entered,
    block(promise) {
      gate = promise;
    },
    advance(ms) {
      now += ms;
    },
    expire() {
      now += 3600001;
    },
    deny(value) {
      denied = value;
    },
    assertSourceOpen() {
      assert.equal(sourceCloses, 0);
    },
    close() {
      providers.forEach((provider) => provider.close());
      this.assertSourceOpen();
    },
  };
}
describe('Two-role cache and lifecycle isolation', () => {
  it('coalesces concurrent requests per role and returns independent credential snapshots', async () => {
    const f = fixture();
    const release = deferred();
    f.block(release.promise);
    const pending = Array.from({ length: 20 }, (_, index) =>
      f.providers[index % 2].getCredentials(),
    );
    try {
      await Promise.all([f.entered.a.promise, f.entered.b.promise]);
      assert.deepEqual(f.calls, { a: 1, b: 1 });
      release.resolve();
      const values = await Promise.all(pending);
      values.forEach((value, index) => assert.equal(value.secretId, `${index % 2 ? 'b' : 'a'}-1`));
      values[0].secretId = 'mutated';
      assert.equal((await f.providers[0].getCredentials()).secretId, 'a-1');
      assert.deepEqual(f.calls, { a: 1, b: 1 });
    } finally {
      release.resolve();
      await Promise.allSettled(pending);
      f.close();
    }
  });
  it('isolates refresh and rejection, never returning another role or expired credentials', async () => {
    const f = fixture();
    try {
      const [a, b] = await Promise.all(f.providers.map((provider) => provider.getCredentials()));
      assert.equal(a.secretId, 'a-1');
      assert.equal(b.secretId, 'b-1');
      f.expire();
      f.deny(true);
      assert.equal((await f.providers[0].getCredentials()).secretId, 'a-2');
      await assert.rejects(f.providers[1].getCredentials(), (error) => {
        assert(error instanceof ClientException);
        assert.equal(error.errorCode, 'authorization_rule_disallowed');
        assert.equal(error.statusCode, 403);
        return true;
      });
      assert.deepEqual(f.calls, { a: 2, b: 2 });
      f.deny(false);
      f.advance(100);
      await assert.rejects(f.providers[1].getCredentials(), {
        errorCode: 'authorization_rule_disallowed',
      });
      assert.deepEqual(f.calls, { a: 2, b: 2 });
      f.advance(900);
      assert.equal((await f.providers[1].getCredentials()).secretId, 'b-3');
      assert.equal((await f.providers[0].getCredentials()).secretId, 'a-2');
      assert.deepEqual(f.calls, { a: 2, b: 3 });
    } finally {
      f.close();
    }
  });
  it('rejects a closed role in flight while its sibling and caller-owned source remain usable', async () => {
    const f = fixture();
    const release = deferred();
    f.block(release.promise);
    const pending = f.providers.map((provider) => provider.getCredentials());
    try {
      await Promise.all([f.entered.a.promise, f.entered.b.promise]);
      const closed = assert.rejects(pending[0], { errorCode: 'Closed' });
      f.providers[0].close();
      release.resolve();
      await closed;
      assert.equal((await pending[1]).secretId, 'b-1');
      await assert.rejects(f.providers[0].getCredentials(), { errorCode: 'Closed' });
      assert.equal((await f.providers[1].getCredentials()).secretId, 'b-1');
      assert.deepEqual(f.calls, { a: 1, b: 1 });
      f.assertSourceOpen();
    } finally {
      release.resolve();
      await Promise.allSettled(pending);
      f.close();
    }
  });
});
