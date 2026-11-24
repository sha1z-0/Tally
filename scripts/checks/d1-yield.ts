import assert from 'node:assert/strict';
import type { Harness } from '../lib/harness.ts';

/**
 * More good jobs per run. A plain "Remote" search on Indeed and LinkedIn mostly returns jobs open only to the US,
 * so the JobSpy source adds a remote search from the owner's home country. Made-up roles and places only.
 */
export default async function d1Yield({ check, section }: Harness) {
  const { jobspyCombos, indeedCountry } = await import('../../server/sources/jobspy.ts');

  section('JobSpy searches from the home country too');

  await check('a remote campaign gets a home-country remote search for every role', () => {
    const combos = jobspyCombos(['Junior Developer', 'AI Engineer'], ['Remote'], 'Ireland');
    assert.deepEqual(combos, [
      { term: 'Junior Developer', location: 'Remote' },
      { term: 'Junior Developer', location: 'Remote, Ireland' },
      { term: 'AI Engineer', location: 'Remote' },
      { term: 'AI Engineer', location: 'Remote, Ireland' },
    ]);
    assert.equal(indeedCountry('Remote, Ireland'), 'Ireland');
  });

  await check('no extra search without a known home country, or when the campaign already names it', () => {
    assert.deepEqual(jobspyCombos(['Analyst'], ['Remote'], null), [{ term: 'Analyst', location: 'Remote' }]);
    assert.deepEqual(jobspyCombos(['Analyst'], ['Remote', 'Dublin'], 'Ireland'), [
      { term: 'Analyst', location: 'Remote' },
      { term: 'Analyst', location: 'Dublin' },
    ]);
  });

  await check('an on-site-only campaign is searched as before', () => {
    assert.deepEqual(jobspyCombos(['Analyst'], ['Amsterdam'], 'Ireland'), [{ term: 'Analyst', location: 'Amsterdam' }]);
    assert.equal(indeedCountry('Somewhere unknown'), null);
  });
}
