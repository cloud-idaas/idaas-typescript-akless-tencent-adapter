const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { assert, archiveName, json, npm, readArchive, run, save } = require('./release-tools.cjs');

// Validate actual package entry points in a fresh consumer containing no PAM package.
const root = path.resolve(__dirname, '..');
const pkg = json(path.join(root, 'package.json'));
const artifacts = path.resolve(
  process.argv[2] || process.env.IDAAS_SDK_ARTIFACT_DIR || '.sdk-artifacts',
);
const output = process.argv[3]
  ? path.resolve(process.argv[3])
  : fs.mkdtempSync(path.join(os.tmpdir(), 'idaas-standalone-'));
fs.mkdirSync(output, { recursive: true });
const coreName = '@cloud-idaas/core-sdk';
const candidates = [
  path.join(artifacts, archiveName(coreName, pkg.dependencies[coreName])),
  path.join(artifacts, archiveName(pkg.name, pkg.version)),
];
for (const archive of candidates) {
  assert(fs.existsSync(archive), 'Missing candidate: ' + archive);
  for (const [name, data] of readArchive(archive).files) {
    if (/\.d\.(ts|mts)$/.test(name))
      assert(
        !data.toString().includes('@cloud-idaas/pam-client-sdk'),
        'PAM declaration dependency: ' + name,
      );
  }
}
save(path.join(output, 'package.json'), {
  private: true,
  name: 'idaas-standalone-consumer',
  version: '0.0.0',
  devDependencies: { typescript: '4.7.4', '@types/node': '20.14.8' },
});
npm(
  ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', ...candidates],
  output,
  { capture: true },
);
const tree = npm(['ls', '--all', '--json'], output, { capture: true });
assert(!tree.includes('@cloud-idaas/pam-client-sdk'), 'Standalone dependency tree contains PAM');
assert(
  !fs.existsSync(path.join(output, 'node_modules/@cloud-idaas/pam-client-sdk')),
  'PAM is installed',
);
save(path.join(output, 'dependency-tree.json'), JSON.parse(tree));
save(path.join(output, 'tsconfig.json'), {
  compilerOptions: {
    strict: true,
    skipLibCheck: false,
    target: 'ES2019',
    module: 'Node16',
    moduleResolution: 'Node16',
    noEmit: true,
  },
  include: ['*.cts', '*.mts'],
});
const providerName = 'IDaaSPamTencentCloudCredentialsProvider';
const types = `
import { ${providerName}, AklessProviderOptions, RoleCredentialSource, CloudAccountRoleAccessCredential } from '${pkg.name}';
import { DefaultHttpClient, resolveTransportConfiguration } from '${coreName}';
declare const source: RoleCredentialSource;
const options: AklessProviderOptions = { roleExternalId: 'role', pamClient: source };
const provider = new ${providerName}(options);
const result: Promise<CloudAccountRoleAccessCredential> = source.obtainAccessCredential('role', 'adapter/1', 900);
const builder = ${providerName}.builder().roleExternalId('role').pamClient(source).cacheOptions({ failureMode: 'STRICT' });
const http = DefaultHttpClient.fromTransportConfiguration(resolveTransportConfiguration({ httpConfiguration: { useHttpsProxy: false } }));
// @ts-expect-error Role IDs remain strings in the public API.
builder.roleExternalId(123);
void [provider, result, http];
`;
for (const extension of ['cts', 'mts'])
  fs.writeFileSync(path.join(output, 'consumer.' + extension), types);
run(
  process.execPath,
  [path.join(output, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.json'],
  output,
  { capture: true },
);
const runtime = `
const assert = require('node:assert/strict');
(async () => {
  const cjs = require('${pkg.name}');
  const esm = await import('${pkg.name}');
  assert.equal(cjs.${providerName}, esm.${providerName});
  let calls = 0;
  const provider = cjs.${providerName}.builder().roleExternalId('role').pamClient({
    async obtainAccessCredential() {
      calls++;
      return {
        accessCredentialExpiresAt: Date.now() / 1000 + 3600,
        alibabaCloudStsToken: { accessKeyId: 'id', accessKeySecret: 'key', securityToken: 'session' },
        awsStsToken: { accessKeyId: 'id', secretAccessKey: 'key', sessionToken: 'session' },
        tencentCloudStsToken: { tmpSecretId: 'id', tmpSecretKey: 'key', token: 'session' },
      };
    },
  }).build();
  try {
    const [a, b] = await Promise.all([provider.getCredentials(), provider.getCredentials()]);
    assert.equal(calls, 1);
    assert.notEqual(a, b);
    assert.ok(Date.parse(a.expiration) > Date.now());
  } finally { provider.close(); }
  await assert.rejects(provider.getCredentials(), { errorCode: 'Closed' });
  console.log('Standalone consumer passed: ' + process.version);
})().catch((error) => { console.error(error); process.exitCode = 1; });
`;
fs.writeFileSync(path.join(output, 'runtime.cjs'), runtime);
for (const version of ['20.0.0', '22.0.0', '24.3.0']) {
  const log = npm(
    ['exec', '--yes', '--prefer-offline', '--package=node@' + version, '--', 'node', 'runtime.cjs'],
    output,
    { capture: true },
  );
  assert(log.includes('Standalone consumer passed: v' + version), 'Unexpected consumer runtime');
  fs.writeFileSync(path.join(output, 'node-' + version + '.log'), log);
}
save(path.join(output, 'verification.json'), {
  package: pkg.name,
  version: pkg.version,
  candidates,
  noPam: true,
  typescript: '4.7.4',
  skipLibCheck: false,
  node: ['20.0.0', '22.0.0', '24.3.0'],
});
console.log('Standalone validation passed: ' + output);
