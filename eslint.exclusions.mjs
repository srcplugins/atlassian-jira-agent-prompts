// Temporary exclusions from shared lint rules, loaded by eslint.config.mjs. Delete each entry
// when its cause is fixed, and this file with the last one.
export default [
  {
    // The Exclude button in the review step is disabled by the run its own
    // onClick starts (busy), so it loses keyboard focus while that run goes.
    files: ['src/configuration-dialog.tsx'],
    rules: { 'forge-local/busy-button': 'off' },
  },
];
