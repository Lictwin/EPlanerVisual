import { describe, expect, it } from 'vitest';
import { formatExportError } from '../exportError';

describe('formatExportError', () => {
    it('does not repeat validation messages already included in the summary', () => {
        const message = 'У перехода "t1" отсутствует исходящая связь';
        expect(formatExportError({
            error: `${message}\n${message}`,
            validationErrors: [
                { message },
                { message }
            ]
        })).toBe(message);
    });

    it('uses the summary when there is no structured validation list', () => {
        expect(formatExportError({ error: 'Ошибка сервера' })).toBe('Ошибка сервера');
    });

    it('uses a fallback for an empty response', () => {
        expect(formatExportError({})).toBe('Ошибка экспорта');
    });
});
