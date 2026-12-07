import { describe, expect, it } from 'vitest';
import {
    formatConditionExpression,
    parseConditionExpression
} from '../conditionExpression';

describe('редактор условий перехода', () => {
    it('разбирает простое условие без пробелов', () => {
        expect(parseConditionExpression('F_Milk_Level==0')).toEqual({
            variable: 'F_Milk_Level',
            operator: '==',
            value: '0'
        });
    });

    it('разбирает все поддерживаемые операторы сравнения', () => {
        for (const operator of ['==', '!=', '>', '<', '>=', '<='] as const) {
            const parsed = parseConditionExpression(`temperature ${operator} 80`);
            expect(parsed?.operator).toBe(operator);
        }
    });

    it('собирает выражение и обрезает лишние пробелы', () => {
        expect(formatConditionExpression({
            variable: ' temperature ',
            operator: '>=',
            value: ' 80 '
        })).toBe('temperature >= 80');
    });

    it('не пытается представить пустое или сложное условие как одну пару', () => {
        expect(parseConditionExpression('')).toBeNull();
        expect(parseConditionExpression('READY')).toBeNull();
        expect(parseConditionExpression('A > 0 && B < 5')).toBeNull();
    });
});
