import { describe, expect, it } from 'vitest';
import { compareRowCounts } from './cutover';

describe('compareRowCounts', () => {
  it('matches identical databases', () => {
    expect(compareRowCounts({ users: 3, posts: 10 }, { posts: 10, users: 3 })).toEqual({
      missing: [],
      extra: [],
      different: [],
    });
  });

  it('names missing, extra and different tables', () => {
    const r = compareRowCounts(
      { users: 3, posts: 10, jobs: 0, sessions: 5 },
      { users: 3, posts: 9, sessions: 5, tulia_tmp: 1 },
    );
    expect(r.missing).toEqual(['jobs']);
    expect(r.extra).toEqual(['tulia_tmp']);
    expect(r.different).toEqual([{ table: 'posts', source: 10, target: 9 }]);
  });

  it('treats an empty table as a table, not a missing one', () => {
    expect(compareRowCounts({ jobs: 0 }, { jobs: 0 }).missing).toEqual([]);
  });
});
