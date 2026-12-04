const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { validateCandidate } = require('./release.cjs');
const { assert, checkMetadata, json, npm } = require('./release-tools.cjs');

async function main() {
  const root = path.resolve(__dirname, '..');
  const pkg = json(path.join(root, 'package.json'));
  checkMetadata(pkg);
  assert(process.versions.node.split('.')[0] === '24', 'CI requires Node 24');
  assert(
    npm(['--version'], root, { capture: true }).trim() === '11.21.1',
    'CI requires npm 11.21.1',
  );
  const output = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'idaas-ci-'));
  console.log('Validation artifacts: ' + output);
  await validateCandidate(root, pkg, output, { waitForUpstreams: false });
  console.log('CI validation completed: ' + pkg.name + '@' + pkg.version);
  if (!process.env.RUNNER_TEMP) fs.rmSync(output, { recursive: true, force: true });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
