import type { NumericString } from './types.js';

export function toUnits(amount: NumericString | number, exponent: number, options?: { stripCommas: boolean }): bigint {
    const input = `${amount}`;
    const cleanedAmount = normalizeDecimalAmount(options?.stripCommas ? input.replace(/,/g, '') : input);
    if (!cleanedAmount) {
        throw new Error('Amount cannot be empty');
    }
    const split = cleanedAmount.split('.');
    const wholePart = split[0];
    const fracPart = split[1] || '';
    if (split.length > 2 || fracPart.length > exponent) {
        throw new Error(`Cannot parse '${amount}'`);
    }
    return BigInt(trimLeadingZeroes(wholePart + fracPart.padEnd(exponent, '0')));
}

export function normalizeDecimalAmount(amount: string): string {
    if (amount.includes(',')) {
        throw new Error('Amounts cannot contain commas. Use an ungrouped dot-decimal string, e.g. "1234.56".');
    }
    return amount.trim();
}

function trimLeadingZeroes(value: string): string {
    value = value.replace(/^0+/, '');
    if (value === '') {
        return '0';
    }
    return value;
}
