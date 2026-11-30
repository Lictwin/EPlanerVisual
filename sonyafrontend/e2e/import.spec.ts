import { test, expect } from '@playwright/test';

const nestedEplanerDocument = {
    schemaVersion: '2026.1',
    procedureCode: 'ImportedNestedE2E',
    timestamp: '2026-11-29T10:00:00.000Z',
    algorithm: {
        type: 'SEQUENTIAL_FLOW',
        steps: [
            {
                id: 'root_step',
                sequenceOrder: 1,
                name: 'Начальный шаг',
                type: 'STEP',
                config: { action: 'START' },
                nextElementId: 'operation_1'
            },
            {
                id: 'operation_1',
                sequenceOrder: 2,
                name: 'Вложенная операция',
                type: 'NESTED_OPERATION',
                referenceSubGraphId: 'operation_1',
                subGraph: {
                    id: 'operation_1',
                    title: 'Вложенная операция',
                    algorithm: {
                        type: 'SEQUENTIAL_FLOW',
                        steps: [
                            {
                                id: 'child_step_1',
                                sequenceOrder: 1,
                                name: 'Дочерний шаг 1',
                                type: 'STEP',
                                config: {},
                                nextElementId: 'child_transition'
                            },
                            {
                                id: 'child_transition',
                                sequenceOrder: 2,
                                type: 'TRANSITION',
                                rules: { expression: 'child.ready == true' },
                                nextElementId: 'child_step_2'
                            },
                            {
                                id: 'child_step_2',
                                sequenceOrder: 3,
                                name: 'Дочерний шаг 2',
                                type: 'STEP',
                                config: {},
                                nextElementId: null
                            }
                        ]
                    }
                },
                nextElementId: null
            }
        ]
    }
};

test('imports an EPlaner JSON file, opens nested graph and keeps breadcrumb below toolbar', async ({ page, request }) => {
    let importedProcedureId: number | undefined;

    try {
        await page.setViewportSize({ width: 1500, height: 900 });
        await page.goto('/');

        const importResponsePromise = page.waitForResponse(response =>
            response.url().includes('/api/procedures/import') &&
            response.request().method() === 'POST'
        );

        await page.getByTestId('procedure-json-import').setInputFiles({
            name: 'ImportedNestedE2E.json',
            mimeType: 'application/json',
            buffer: Buffer.from(JSON.stringify(nestedEplanerDocument))
        });

        const importResponse = await importResponsePromise;
        expect(importResponse.ok(), 'Импорт тестового JSON должен завершиться успешно').toBeTruthy();
        const importResult = await importResponse.json();
        importedProcedureId = Number(importResult.id);
        expect(Number.isInteger(importedProcedureId)).toBe(true);

        await expect(page.getByText('Добавить элементы')).toBeVisible();
        await expect(page.locator('.react-flow__node')).toHaveCount(2);

        const operation = page.locator('.react-flow__node-nestedOperation');
        await expect(operation).toBeVisible();
        await operation.dblclick();

        await expect(page.getByRole('navigation', { name: 'Путь вложенности схемы' })).toContainText('Вложенная операция');
        await expect(page.locator('.react-flow__node')).toHaveCount(3);

        const toolbarBox = await page.locator('.canvas-toolbar').boundingBox();
        const breadcrumbBox = await page.locator('.canvas-breadcrumbs').boundingBox();
        if (!toolbarBox || !breadcrumbBox) {
            throw new Error('Не удалось измерить панель инструментов или хлебные крошки.');
        }
        expect(breadcrumbBox.y).toBeGreaterThanOrEqual(toolbarBox.y + toolbarBox.height);
    } finally {
        // Не оставляем импортированную E2E-схему в пользовательской SQLite-базе.
        if (importedProcedureId !== undefined && Number.isInteger(importedProcedureId)) {
            const deleteResponse = await request.delete(
                `http://localhost:3001/api/procedures/${importedProcedureId}`,
                { timeout: 5000 }
            ).catch(() => null);
            if (deleteResponse && !deleteResponse.ok()) {
                console.warn(`Не удалось удалить тестовую схему ${importedProcedureId}`);
            }
        }
    }
});
