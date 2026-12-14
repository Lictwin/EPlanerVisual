export type ExportApiErrorResponse = {
    error?: unknown;
    validationErrors?: Array<{ message?: unknown }>;
};

/**
 * Backend validation responses carry both a summary and a structured list.
 * The summary already contains the joined messages, so showing both repeats
 * every validation error. Prefer the structured list and de-duplicate it.
 */
export function formatExportError(
    response: ExportApiErrorResponse,
    fallback = 'Ошибка экспорта'
): string {
    const messages = Array.isArray(response.validationErrors)
        ? [...new Set(response.validationErrors
            .map(item => item?.message)
            .filter((message): message is string =>
                typeof message === 'string' && message.trim().length > 0
            ))]
        : [];

    if (messages.length > 0) return messages.join('\n');

    return typeof response.error === 'string' && response.error.trim()
        ? response.error
        : fallback;
}
