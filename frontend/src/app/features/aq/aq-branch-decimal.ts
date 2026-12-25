export const aqNumericComparisons = ['equal', 'notEqual', 'lessThan', 'atMost', 'greaterThan', 'atLeast'] as const;
export type AqNumericComparison = typeof aqNumericComparisons[number];
export interface AqBranchDecimal { decimal: string }

const maxCoefficient = 79228162514264337593543950335n;
const maxScale = 28;

export function branchDecimal(raw: string): AqBranchDecimal | undefined {
  const match = /^(-?)([0-9]*)(?:\.([0-9]+))?$/.exec(raw);
  if (!match) return undefined;

  const [, sign, integer, fraction = ''] = match;
  if (!integer && !fraction) return undefined;
  const whole = integer.replace(/^0+/, '');
  const decimalPlaces = fraction.replace(/0+$/, '');
  const coefficient = (whole + decimalPlaces).replace(/^0+/, '');
  if (!coefficient) return { decimal: '0' };
  if (decimalPlaces.length > maxScale || coefficient.length > 29 || BigInt(coefficient) > maxCoefficient) return undefined;

  return { decimal: sign + (whole || '0') + (decimalPlaces ? '.' + decimalPlaces : '') };
}

export function readBranchDecimal(value: unknown): AqBranchDecimal | undefined {
  if (!value || typeof value !== 'object' || !('decimal' in value) || typeof value.decimal !== 'string' ||
      Object.keys(value).length !== 1 || value.decimal.length > 31) return undefined;
  const operand = branchDecimal(value.decimal);
  return operand?.decimal === value.decimal ? operand : undefined;
}
