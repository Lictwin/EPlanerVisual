import { readFile } from 'node:fs/promises';

import { test, expect, type Page, type Locator } from '@playwright/test';

// Добавление блока на свободную область холста.
// Шапка Canvas является плавающим overlay над React Flow. Нельзя
// использовать координаты первой строки (y=60): там находится кнопка
// «Выровнять», которая перехватывает pointer events. Сдвигаем весь
// тестовый layout вниз на одинаковую величину, сохраняя взаимное
// расположение элементов.
async function addBlock(
  page: Page,
  label: string,
  x: number,
  y: number
) {
  const source = page.locator('[draggable="true"]')
    .filter({ hasText: label });
  const pane = page.locator('.react-flow__pane');

  await expect(source).toHaveCount(1);
  await expect(pane).toBeVisible();

  const paneBox = await pane.boundingBox();
  const headerBox = await page.locator('.canvas-header').boundingBox();
  if (!paneBox) {
    throw new Error('Не удалось определить область рабочего холста.');
  }

  // Все координаты ниже заданы относительно исходной первой точки y=60.
  const plannedFirstDropY = 60;
  const safeFirstDropY = headerBox
    ? Math.ceil(headerBox.y + headerBox.height - paneBox.y + 24)
    : plannedFirstDropY;
  const layoutOffsetY = Math.max(0, safeFirstDropY - plannedFirstDropY);
  const targetY = y + layoutOffsetY;

  if (x <= 0 || x >= paneBox.width || targetY <= 0 || targetY >= paneBox.height) {
    throw new Error(
      `Точка размещения блока «${label}» вне рабочей области: ${x}, ${targetY}.`
    );
  }

  // Дополнительная защита: диагностируем overlay вместо ожидания dragTo
  // до общего таймаута E2E-теста.
  const absoluteTarget = { x: paneBox.x + x, y: paneBox.y + targetY };
  const interceptedByHeader = await page.evaluate(({ x: pointX, y: pointY }) => {
    return Boolean(document.elementFromPoint(pointX, pointY)?.closest('.canvas-header'));
  }, absoluteTarget);

  if (interceptedByHeader) {
    throw new Error(
      `Точка размещения блока «${label}» перекрыта панелью Canvas: ${x}, ${targetY}.`
    );
  }

  await source.dragTo(pane, {
    targetPosition: { x, y: targetY },
    timeout: 15000
  });
}

// Соединение двух портов React Flow

async function connectHandles(
  page: Page,
  sourceNode: Locator,
  sourceHandle: string,
  targetNode: Locator,
  targetHandle: string
) {
  const source = sourceNode.locator(
    `.react-flow__handle[data-handleid="${sourceHandle}"]`
  );

  const target = targetNode.locator(
    `.react-flow__handle[data-handleid="${targetHandle}"]`
  );

  await expect(source).toBeVisible();
  await expect(target).toBeVisible();

  const sourceBox = await source.boundingBox();
  const targetBox = await target.boundingBox();

  if (!sourceBox || !targetBox) {
    throw new Error(
      `Не найдены порты ${sourceHandle} → ${targetHandle}`
    );
  }

  const startX = sourceBox.x + sourceBox.width / 2;
  const startY = sourceBox.y + sourceBox.height / 2;
  const endX = targetBox.x + targetBox.width / 2;
  const endY = targetBox.y + targetBox.height / 2;

  await page.mouse.move(startX, startY);
  await page.mouse.down();

  await page.mouse.move(startX, startY + 20, {
    steps: 5
  });

  await page.mouse.move(endX, endY, {
    steps: 30
  });

  await page.waitForTimeout(300);
  await page.mouse.up();

  await expect(page.locator('.react-flow__edge')).not.toHaveCount(
    0,
    { timeout: 3000 }
  );
}


// Два теста: AND и OR
for (const branchType of ['AND', 'OR'] as const) {
  test(`E2E: ветвление и объединение ${branchType}`, async ({
    page,
    request
  }) => {
    test.setTimeout(90000);
    await page.setViewportSize({ width: 1600, height: 1000 });

    const procedureName = `E2E ${branchType} ${Date.now()}`;
    let procedureId: number | undefined;

    const dialogErrors: string[] = [];
    const connectLogs: string[] = [];

    // Обрабатываем диалоги: prompt — название схемы,
    // alert — сохраняем текст ошибки для диагностики.
    page.on('dialog', async dialog => {
      const message = dialog.message();

      if (dialog.type() === 'prompt') {
        await dialog.accept(procedureName);
      } else {
        dialogErrors.push(message);
        console.log(`${branchType}: ALERT: ${message}`);
        await dialog.dismiss();
      }
    });

    // Отслеживаем вызов onConnect в Canvas.tsx
    page.on('console', async message => {
      if (message.text().includes('CONNECT:')) {
        const args = await Promise.all(
          message.args().map(arg => arg.jsonValue().catch(() => null))
        );

        const log = JSON.stringify(args);
        connectLogs.push(log);
        console.log(`${branchType}: BROWSER CONNECT: ${log}`);
      }
    });

    page.on('pageerror', error => {
      console.log(`${branchType}: PAGE ERROR: ${error.message}`);
    });

    try {
      // 1. Создаём схему
      await page.goto('/');

      const createPromise = page.waitForResponse(response =>
        response.url().includes('/api/procedures') &&
        response.request().method() === 'POST'
      );

      await page.getByRole('button', {
        name: /Создать новую схему/
      }).click();

      const createResponse = await createPromise;

      expect(
        createResponse.ok(),
        'Не удалось создать схему'
      ).toBeTruthy();

      const created = await createResponse.json();
      procedureId = created.id;

      await expect(
        page.getByText('Добавить элементы')
      ).toBeVisible();

      console.log(`${branchType}: схема создана`);

      // 2. Добавляем блоки
     await addBlock(page, 'Шаг', 500, 60);
await addBlock(page, 'Шина', 500, 190);
await addBlock(page, 'Переход', 150, 340);
await addBlock(page, 'Переход', 850, 340);
await addBlock(page, 'Шаг', 150, 490);
await addBlock(page, 'Шаг', 850, 490);
await addBlock(page, 'Шина', 500, 640);
await addBlock(page, 'Шаг', 500, 760);

      await expect(
        page.locator('.react-flow__node')
      ).toHaveCount(8);

      const buses = page.locator('.react-flow__node-branchBus');
const steps = page.locator('.react-flow__node-technologicalStep');      const transitions = page.locator(
        '.react-flow__node-logicalTransition'
      );

      const startStep = steps.nth(0);
      const branchStep1 = steps.nth(1);
      const branchStep2 = steps.nth(2);
      const endStep = steps.nth(3);

      const splitBus = buses.nth(0);
      const mergeBus = buses.nth(1);

      const transition1 = transitions.nth(0);
      const transition2 = transitions.nth(1);

      console.log(`${branchType}: восемь блоков добавлены`);

      // 3. Настраиваем шину разделения
      await splitBus.click();

      const selects = page.locator('select');
      const numberInputs = page.locator('input[type="number"]');

      await selects.nth(0).selectOption('split');
      await numberInputs.nth(2).fill('2');
      await selects.nth(1).selectOption(branchType);

      // 4. Настраиваем шину объединения
      await mergeBus.click();

      await selects.nth(0).selectOption('merge');
      await numberInputs.nth(2).fill('2');
      await selects.nth(1).selectOption(branchType);

      // Проверяем динамические порты
      await expect(
        splitBus.locator('[data-handleid="out-1"]')
      ).toBeVisible();

      await expect(
        splitBus.locator('[data-handleid="out-2"]')
      ).toBeVisible();

      await expect(
        mergeBus.locator('[data-handleid="in-1"]')
      ).toBeVisible();

      await expect(
        mergeBus.locator('[data-handleid="in-2"]')
      ).toBeVisible();

      console.log(`${branchType}: шины настроены`);

      // 5. Начальный шаг → вход шины
      await connectHandles(
        page,
        startStep,
        'out',
        splitBus,
        'in'
      );

      await page.waitForTimeout(1000);

      console.log(
        `${branchType}: после первого соединения рёбер:`,
        await page.locator('.react-flow__edge').count()
      );

      console.log(
        `${branchType}: ошибки диалогов:`,
        JSON.stringify(dialogErrors)
      );

      console.log(
        `${branchType}: события onConnect:`,
        JSON.stringify(connectLogs)
      );

      // Если соединение не появилось, получим понятную диагностику
      expect(
        await page.locator('.react-flow__edge').count(),
        `Не создано первое соединение. Диалоги: ${dialogErrors.join('; ')}`
      ).toBe(1);

      expect(dialogErrors).toEqual([]);

      // 6. Первая ветка
      await connectHandles(
        page,
        splitBus,
        'out-1',
        transition1,
        'in'
      );

      await expect(page.locator('.react-flow__edge')).toHaveCount(2);

      await connectHandles(
        page,
        transition1,
        'out',
        branchStep1,
        'in'
      );

      await expect(page.locator('.react-flow__edge')).toHaveCount(3);

      await connectHandles(
        page,
        branchStep1,
        'out',
        mergeBus,
        'in-1'
      );

      await expect(page.locator('.react-flow__edge')).toHaveCount(4);

      console.log(`${branchType}: первая ветка подключена`);

      // 7. Вторая ветка
      await connectHandles(
        page,
        splitBus,
        'out-2',
        transition2,
        'in'
      );

      await expect(page.locator('.react-flow__edge')).toHaveCount(5);

      await connectHandles(
        page,
        transition2,
        'out',
        branchStep2,
        'in'
      );

      await expect(page.locator('.react-flow__edge')).toHaveCount(6);

      await connectHandles(
        page,
        branchStep2,
        'out',
        mergeBus,
        'in-2'
      );

      await expect(page.locator('.react-flow__edge')).toHaveCount(7);

      console.log(`${branchType}: вторая ветка подключена`);

      // 8. Объединение → конечный шаг
      await connectHandles(
        page,
        mergeBus,
        'out',
        endStep,
        'in'
      );

      await expect(page.locator('.react-flow__edge')).toHaveCount(8);

      console.log(`${branchType}: все восемь соединений созданы`);

      // 9. Проверяем доступность экспорта
      await expect(
        page.getByRole('button', {
          name: 'Экспорт в EPlaner'
        })
      ).toBeEnabled();

      console.log(`${branchType}: схема прошла проверку`);

      // 10. Download the exported EPlaner JSON and validate its structure.
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Экспорт в EPlaner' }).click()
      ]);
      const downloadPath = await download.path();
      expect(downloadPath, 'Файл экспорта не был скачан').toBeTruthy();

      const exported = JSON.parse(await readFile(downloadPath!, 'utf8'));
      expect(exported.schemaVersion).toBe('2026.1');
      expect(exported.procedureCode).toBe(procedureName);
      expect(exported.algorithm.type).toBe('SEQUENTIAL_FLOW');
      expect(exported.algorithm.steps).toHaveLength(8);
      expect(exported.algorithm.steps.some(
        (item: { type: string; branchType?: string }) =>
          item.type === 'BRANCH_SPLIT' && item.branchType === branchType
      )).toBe(true);
      expect(exported.algorithm.steps.some(
        (item: { type: string; branchType?: string }) =>
          item.type === 'BRANCH_MERGE' && item.branchType === branchType
      )).toBe(true);

      console.log(`${branchType}: JSON export downloaded and validated`);

    } finally {
      // Удаляем тестовую схему
      if (procedureId !== undefined) {
        try {
          const deleteResponse = await request.delete(
            `http://localhost:3001/api/procedures/${procedureId}`,
            { timeout: 5000 }
          );

          if (!deleteResponse.ok()) {
            console.log(
              `Не удалось удалить тестовую схему ${procedureId}`
            );
          }
        } catch {
          console.log(
            `Проверь удаление тестовой схемы ${procedureId}`
          );
        }
      }
    }
  });
}
