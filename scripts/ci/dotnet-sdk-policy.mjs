// The repository's release SDK policy has two exact, audited choices:
// stable .NET 10 for production and the exact .NET 11 servicing candidate.
// Keep this pure so negative controls can exercise it without Docker or tokens.
export function resolveDotnetSdkPolicy(policy) {
  const version = policy?.version;
  const stable = typeof version === 'string' &&
    /^10\.0\.\d{3}$/.test(version) &&
    policy.rollForward === 'disable' &&
    policy.allowPrerelease === false;
  const ga11 = version === '11.0.101' &&
    policy.rollForward === 'disable' &&
    policy.allowPrerelease === false;
  return {
    approved: stable || ga11,
    sdkImageTag: version,
    runtimeTagPattern: ga11 ? '11\\.0\\.1' : '10\\.0\\.\\d+',
  };
}
