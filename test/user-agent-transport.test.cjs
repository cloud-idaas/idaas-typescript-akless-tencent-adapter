const assert = require('node:assert/strict');
const https = require('node:https');
const { DefaultHttpClient } = require('@cloud-idaas/core-sdk');
const { IDaaSPamAklessCredentialFactory: Factory } = require('@cloud-idaas/akless-tencent-adapter');

describe('User-Agent with an injected default transport', () => {
  for (const [label, httpConfiguration, expected] of [
    ['hostname opt-out', { userAgentHostnameEnabled: false }, undefined],
    ['override', { userAgent: 'Override/1' }, 'Override/1'],
    ['transport defaults', undefined, 'Transport/1'],
  ]) {
    it(`respects ${label} on the outgoing request`, async () => {
      const httpClient = new DefaultHttpClient({ userAgent: 'Transport/1' });
      const options = {
        developerApiEndpoint: 'https://pam.example',
        idaasInstanceId: 'instance',
        credentialProvider: { getAccessToken: async () => 'example' },
        httpClient,
        httpConfiguration,
      };
      const client = Factory.createTencentCloudCredentialsProvider('role', options);
      const original = https.request;
      let agent;
      try {
        https.request = (_url, request) => {
          agent = request.headers['user-agent'];
          throw new Error('Stop before network I/O');
        };
        await assert.rejects(client.getCredential());
      } finally {
        https.request = original;
        client.close();
        httpClient.close();
      }
      if (expected) assert.equal(agent, expected);
      else {
        assert.ok(agent.startsWith('idaas-typescript-akless-tencent-adapter/'));
        assert.ok(!agent.includes(' hostname/'));
      }
    });
  }
});
