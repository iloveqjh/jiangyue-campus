import uniHelper from '@uni-helper/eslint-config'

export default uniHelper({
  // Preserve these original registry responses as audit evidence.
  ignores: [
    // Immutable migration snapshots include old source and raw audit records;
    // lint current product code without rewriting those historical artifacts.
    'docs/migration/**',
    'docs/evidence/project-closeout-2026-10-10/root-audit-before-ws.json',
    'docs/evidence/project-closeout-2026-10-10/root-bulk-after-ws.json',
  ],
}, {
  name: 'nanyue/node-test-runner',
  files: ['tests/latest-request.test.mjs', 'tests/pagination.test.mjs', 'tests/audit-fixes.test.mjs', 'tests/dependency-regressions.test.mjs', 'tests/cloud-resource-plan.test.mjs'],
  rules: {
    // These suites run with node --test. Replace the Vitest-only import rule
    // with an explicit runner boundary; retain all other test and source rules.
    'test/no-import-node-test': 'off',
    'no-restricted-imports': ['error', { paths: ['vitest', '@jest/globals'] }],
  },
}, {
  name: 'nanyue/pnpm-10-install-security',
  files: ['pnpm-workspace.yaml'],
  rules: {
    // pnpm 10 supports this policy; minimumReleaseAgeExcludePrune needs 11.22.
    // Retain an error-level security check instead of adding an inert setting.
    'pnpm/yaml-enforce-settings': ['error', {
      autofix: false,
      settings: { shellEmulator: true, trustPolicy: 'no-downgrade', strictDepBuilds: true },
      requiredFields: ['allowBuilds'],
      forbiddenFields: ['dangerouslyAllowAllBuilds', 'trustPolicyExclude', 'trustPolicyIgnoreAfter'],
    }],
  },
})
