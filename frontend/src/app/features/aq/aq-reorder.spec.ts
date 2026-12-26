import { expect, test } from 'vitest';
import { reordered } from './aq-reorder';

test.each([
  { reason: 'negative source', from: -1, destination: 1 },
  { reason: 'source equal to length', from: 3, destination: 0 },
  { reason: 'negative destination', from: 1, destination: -1 },
  { reason: 'destination equal to length', from: 0, destination: 3 },
  { reason: 'unchanged position', from: 1, destination: 1 },
])('keeps the original question order and array for $reason', ({ from, destination }) => {
  const questions = ['first', 'middle', 'last'];

  expect(reordered(questions, from, destination)).toBe(questions);
  expect(questions).toEqual(['first', 'middle', 'last']);
});
