import { expect, test } from 'vitest';
import { digitAt, formatNumber, leadingPlace, parseNumber, stepAtPlace } from '../../src/model/decimal';

test('steps are exact decimals', () => {
  expect(stepAtPlace(0.1, -1, 2)).toBe(0.3);
  expect(stepAtPlace(0, -3, 7)).toBe(0.007);
  expect(stepAtPlace(0.3, -1, -4)).toBe(-0.1);
  expect(stepAtPlace(48000, 0, 1)).toBe(48001);
  expect(stepAtPlace(9.9, -1, 1)).toBe(10);
  expect(stepAtPlace(1e-7, -7, 1)).toBe(2e-7);
  expect(stepAtPlace(1e30, 30, -1)).toBe(0);
});
test('digits', () => {
  expect([3, 2, 1, 0, -1, -2].map((p) => digitAt(-1234.5, p))).toEqual([1, 2, 3, 4, 5, 0]);
  expect(leadingPlace(0.05)).toBe(-2);
  expect(leadingPlace(0)).toBe(0);
});
test('typed text', () => {
  expect(parseNumber('-.5')).toBe(-0.5);
  expect(parseNumber('2e-3')).toBe(0.002);
  for (const bad of ['', '-', '.', '1.2.3', '0x10', 'NaN', 'Infinity']) expect(parseNumber(bad)).toBeNull();
});
test('formatted text identifies the 32-bit float', () => {
  for (const v of [0.1, 1 / 3, -1e-9, 123456.789, 3.4e38, 1e-40, 48000]) {
    expect(Math.fround(Number(formatNumber(v)))).toBe(Math.fround(v));
  }
});
