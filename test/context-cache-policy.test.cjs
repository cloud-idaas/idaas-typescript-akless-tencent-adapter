const assert = require('node:assert/strict');
const { HttpException, resolveTransportConfiguration } = require('@cloud-idaas/core-sdk');
const { IDaaSPamTencentCloudCredentialsProvider: Provider } = require('../src');
const quiet = { info() {}, warn() {}, error() {} };

describe('Context cache policy independent of query ownership', () => {
  for (const contextMode of [undefined, 'STRICT', 'LENIENT']) {
    for (const override of [undefined, 'STRICT', 'LENIENT']) {
      for (const injected of [false, true]) {
        it(`inherits ${contextMode || 'default'} with ${override || 'no'} override and ${injected ? 'borrowed' : 'internal'} query`, async () => {
          let now = Date.now();
          let failed = false;
          let calls = 0;
          let closes = 0;
          let identityReads = 0;
          const query = async () => {
            calls++;
            if (failed) throw new HttpException('Synthetic refresh failure', 'ReadTimeOut');
            return {
              accessCredentialExpiresAt: (now + 10000) / 1000,
              tencentCloudStsToken: {
                tmpSecretId: 'synthetic-id',
                tmpSecretKey: 'synthetic-key',
                token: 'synthetic-token',
              },
            };
          };
          const borrowed = {
            obtainAccessCredential: query,
            close() {
              closes++;
            },
          };
          const clientContext = {
            configuration: {
              clientId: 'client',
              idaasInstanceId: 'instance',
              developerApiEndpoint: 'https://pam.example',
              authnConfiguration: { authnMethod: 'CLIENT_SECRET_POST' },
              failureMode: contextMode,
            },
            transport: resolveTransportConfiguration({
              httpConfiguration: { useHttpsProxy: false },
            }),
            async getCredentialProvider() {
              identityReads++;
              return {
                async getAccessToken() {
                  return 'synthetic-bearer';
                },
              };
            },
          };
          const http = {
            async send() {
              return {
                statusCode: 200,
                headers: {},
                body: JSON.stringify({ cloudAccountRoleAccessCredential: await query() }),
              };
            },
            close() {
              closes++;
            },
          };
          const provider = new Provider({
            roleExternalId: 'role',
            clientContext,
            ...(injected ? { pamClient: borrowed } : { httpClient: http }),
            cache: {
              clock: () => now,
              monotonicClock: () => now,
              random: () => 0,
              logger: quiet,
              failureMode: override,
            },
          });
          try {
            const first = await provider.getCredentials();
            assert.equal(calls, 1);
            now += 9500;
            failed = true;
            if ((override || contextMode || 'LENIENT') === 'STRICT') {
              await assert.rejects(provider.getCredentials(), { errorCode: 'ReadTimeOut' });
            } else {
              assert.deepEqual(await provider.getCredentials(), first);
            }
            assert.equal(calls, 2);
            now += 501;
            await assert.rejects(provider.getCredentials(), { errorCode: 'ReadTimeOut' });
            assert.equal(calls, 3);
            failed = false;
            now += 100;
            await assert.rejects(provider.getCredentials(), { errorCode: 'ReadTimeOut' });
            assert.equal(calls, 3);
            now += 900;
            assert(Date.parse((await provider.getCredentials()).expiration) > now);
            assert.equal(calls, 4);
            assert.equal(identityReads, injected ? 0 : 4);
          } finally {
            provider.close();
            assert.equal(closes, 0);
          }
        });
      }
    }
  }
});
