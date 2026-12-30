import { publicBranchPath, type AqPublicBranchSnapshot } from './aq-public-branch-path';

describe('published respondent branch paths', () => {
  it('compares a numeric answer against an exact decimal inside an ordered condition group', () => {
    const snapshot: AqPublicBranchSnapshot = { version: 1, questions: [
      { fieldKey: 'consent', transitions: [] },
      { fieldKey: 'amount', transitions: [
        { condition: { kind: 'all', children: [
          { kind: 'comparison', fieldKey: 'consent', comparison: 'equal', operand: true },
          { kind: 'any', children: [
            { kind: 'comparison', fieldKey: 'amount', comparison: 'lessThan', operand: { decimal: '0.1000000000000000000000000001' } },
            { kind: 'comparison', fieldKey: 'amount', comparison: 'isAbsent' },
          ] },
        ] }, destination: { kind: 'section', key: 'final' } },
        { condition: { kind: 'comparison', fieldKey: 'amount', comparison: 'isPresent' },
          destination: { kind: 'complete' } },
      ] },
      { fieldKey: 'middle', transitions: [] },
      { fieldKey: 'end', sectionKey: 'final', transitions: [] },
    ] };

    expect(publicBranchPath(snapshot, new Map<string, boolean | number>([['consent', true], ['amount', 0.1]])))
      .toEqual([0, 1, 3]);
    expect(publicBranchPath(snapshot, new Map<string, boolean | number>([['consent', false], ['amount', 0.1]])))
      .toEqual([0, 1]);
  });

  it('rejects a missing or backward destination', () => {
    for (const key of ['missing', 'first']) {
      const snapshot: AqPublicBranchSnapshot = { version: 1, questions: [
        { fieldKey: 'first', transitions: [], fallback: { kind: 'question', key } },
      ] };
      expect(publicBranchPath(snapshot, new Map())).toBeUndefined();
    }
  });
});
