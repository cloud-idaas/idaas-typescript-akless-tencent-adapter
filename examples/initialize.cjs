const { IDaaSCredentialProviderFactory } = require('@cloud-idaas/core-sdk');
const { createTencentCloudCredentialsProvider } = require('@cloud-idaas/akless-tencent-adapter');

async function main() {
  await IDaaSCredentialProviderFactory.init();
  try {
    // Use 900 to 43200 whole seconds, subject to the target role maximum.
    // For the PAM default, call createTencentCloudCredentialsProvider(roleId).
    const provider = createTencentCloudCredentialsProvider(
      process.env.IDAAS_ROLE_EXTERNAL_ID || 'role-id',
      { durationSeconds: 1800 },
    );
    try {
      await provider.getCredential();
    } finally {
      provider.close();
    }
  } finally {
    await IDaaSCredentialProviderFactory.close();
  }
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : 'SDK call failed');
  process.exitCode = 1;
});
