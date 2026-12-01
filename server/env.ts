/**
 * Tally's environment settings are named TALLY_<NAME>. Before the rename the
 * app was called Bureau and read BUREAU_<NAME>; those old names still work so
 * an existing .env, launcher or service definition keeps running unchanged.
 * The new name wins when both are set (an empty TALLY_ value counts as set).
 */
export function envVar(name: string): string | undefined {
  return process.env[`TALLY_${name}`] ?? process.env[`BUREAU_${name}`];
}
