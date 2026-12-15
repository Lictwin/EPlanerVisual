
const express = require('express');
const router = express.Router();
const { PrismaClient } = require('@prisma/client');
const prisma = new PrismaClient();

const { convertToEPlaner } = require('../converter/eplanerConverter');

const {
  importEplanerDocument,
  ImportFormatError
} = require('../converter/eplanerImporterRC1');

const {
  validateAndConvert
} = require('../converter/eplanerConverterRC1');

function parsePositiveInt(value) {
  if (value === undefined || value === null) return null;

  const str = String(value).trim();

  if (!/^\d+$/.test(str)) return null;

  const num = Number(str);

  if (!Number.isSafeInteger(num) || num <= 0) return null;

  return num;
}

function parseCanvasInput(rawInput) {
  let parsed = rawInput;

  if (typeof rawInput === 'string') {
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      return {
        error: 'Некорректный формат JSON в raw_canvas_data'
      };
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      error: 'Поле raw_canvas_data должно быть объектом'
    };
  }

  if (parsed.nodes !== undefined && !Array.isArray(parsed.nodes)) {
    return {
      error: 'Поле raw_canvas_data.nodes должно быть массивом'
    };
  }

  if (parsed.edges !== undefined && !Array.isArray(parsed.edges)) {
    return {
      error: 'Поле raw_canvas_data.edges должно быть массивом'
    };
  }

  return { data: parsed };
}

async function hasHierarchyCycle(targetId, newParentId) {
  let currentParentId = newParentId;
  const visited = new Set([targetId]);

  while (currentParentId !== null && currentParentId !== undefined) {
    if (visited.has(currentParentId)) {
      return true;
    }

    visited.add(currentParentId);

    const parentRecord = await prisma.procedure.findUnique({
      where: { id: currentParentId },
      select: { parent_id: true }
    });

    if (!parentRecord) break;

    currentParentId = parentRecord.parent_id;
  }

  return false;
}

function parseStoredCanvas(record) {
  try {
    return JSON.parse(record.raw_canvas_data);
  } catch {
    return null;
  }
}

function getGraphId(record) {
  const canvas = parseStoredCanvas(record);

  return canvas?.__graph?.graphId ??
    (record.parent_id === null ? 'root' : null);
}

async function findGraphRecord(client, procedureId, graphId) {
  const root = await client.procedure.findUnique({
    where: { id: procedureId }
  });

  if (!root) return null;

  if (graphId === 'root') return root;

  const queue = [root];

  while (queue.length > 0) {
    const parent = queue.shift();

    const children = await client.procedure.findMany({
      where: { parent_id: parent.id }
    });

    for (const child of children) {
      if (getGraphId(child) === graphId) {
        return child;
      }

      queue.push(child);
    }
  }

  return null;
}

async function collectNestedGraphs(client, procedureId) {
  const root = await client.procedure.findUnique({
    where: { id: procedureId }
  });

  if (!root) return [];

  const result = [];

  const queue = [
    {
      record: root,
      graphId: 'root'
    }
  ];

  while (queue.length > 0) {
    const current = queue.shift();

    const children = await client.procedure.findMany({
      where: { parent_id: current.record.id }
    });

    for (const child of children) {
      const canvas = parseStoredCanvas(child);
      const graphId = canvas?.__graph?.graphId;

      if (
        !graphId ||
        !Array.isArray(canvas?.nodes) ||
        !Array.isArray(canvas?.edges)
      ) {
        throw new Error(
          `Повреждены данные вложенной схемы с ID ${child.id}`
        );
      }

      result.push({
        graph_id: graphId,
        parent_id: current.graphId,
        operation_id: graphId,
        title: canvas.__graph.title || child.name,
        raw_canvas_data: {
          nodes: canvas.nodes,
          edges: canvas.edges
        }
      });

      queue.push({
        record: child,
        graphId
      });
    }
  }

  return result;
}

// Получение списка процедур.
router.get('/', async (req, res) => {
  try {
    let whereClause;

    if (req.query.parentId !== undefined) {
      if (req.query.parentId === 'null') {
        whereClause = { parent_id: null };
      } else {
        const parsedParentId = parsePositiveInt(req.query.parentId);

        if (parsedParentId === null) {
          return res.status(400).json({
            error: 'Некорректный parentId'
          });
        }

        whereClause = { parent_id: parsedParentId };
      }
    }

    const procedures = await prisma.procedure.findMany({
      where: whereClause,
      select: {
        id: true,
        name: true,
        parent_id: true,
        created_at: true,
        updated_at: true
      },
      orderBy: {
        updated_at: 'desc'
      }
    });

    return res.json(procedures);
  } catch (err) {
    console.error('Ошибка при получении списка процедур:', err);

    return res.status(500).json({
      error: 'Не удалось получить список процедур'
    });
  }
});

// Импорт EPlaner JSON или резервной копии React Flow.
router.post('/import', async (req, res) => {
  try {
    const { document, fileName } = req.body || {};

    const imported = importEplanerDocument(
      document,
      fileName || ''
    );

    const rootCanvas = {
      ...imported.rootCanvasData,
      __graph: {
        graphId: 'root',
        title: 'Главная схема'
      }
    };

    const exportData = validateAndConvert(
      imported.rootCanvasData,
      imported.name,
      {
        graphId: 'root',
        nestedGraphs: imported.nestedGraphs
      }
    );

    const created = await prisma.$transaction(async (tx) => {
      const root = await tx.procedure.create({
        data: {
          name: imported.name,
          raw_canvas_data: JSON.stringify(rootCanvas),
          eplaner_ready_data: JSON.stringify(exportData),
          parent_id: null
        }
      });

      const graphRecords = new Map([
        ['root', root]
      ]);

      const pending = [...imported.nestedGraphs];

      while (pending.length > 0) {
        let savedInPass = 0;

        for (let i = pending.length - 1; i >= 0; i--) {
          const graph = pending[i];

          const parent = graphRecords.get(graph.parent_id);

          if (!parent) continue;

          const storedCanvas = {
            ...graph.raw_canvas_data,
            __graph: {
              graphId: graph.graph_id,
              title: graph.title
            }
          };

          const child = await tx.procedure.create({
            data: {
              name: graph.title,
              raw_canvas_data: JSON.stringify(storedCanvas),
              parent_id: parent.id
            }
          });

          graphRecords.set(graph.graph_id, child);

          pending.splice(i, 1);
          savedInPass++;
        }

        if (savedInPass === 0) {
          throw new Error(
            'Не удалось определить родительскую схему для одной из вложенных операций'
          );
        }
      }

      return root;
    });

    return res.status(201).json({
      id: created.id,
      name: created.name,
      message: 'Схема успешно импортирована'
    });
  } catch (err) {
    console.error('Ошибка импорта:', err);

    const status = err instanceof ImportFormatError ? 400 : 500;

    return res.status(status).json({
      error: err.message || 'Не удалось импортировать схему',
      code: err.code || 'ERR_IMPORT_FAILED'
    });
  }
});

// Сохранение главного графа.
router.put('/:id', async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);

    if (id === null) {
      return res.status(400).json({
        error: 'Некорректный ID процедуры'
      });
    }

    const existing = await prisma.procedure.findUnique({
      where: { id }
    });

    if (!existing) {
      return res.status(404).json({
        error: 'Процедура не найдена'
      });
    }

    const canvasResult = parseCanvasInput(
      req.body?.raw_canvas_data
    );

    if (canvasResult.error) {
      return res.status(400).json({
        error: canvasResult.error
      });
    }

    const name =
      typeof req.body.name === 'string' && req.body.name.trim()
        ? req.body.name.trim()
        : existing.name;

    const rawCanvas = {
      ...canvasResult.data,
      __graph: {
        graphId: 'root',
        title: 'Главная схема'
      }
    };

    const updated = await prisma.procedure.update({
      where: { id },
      data: {
        name,
        raw_canvas_data: JSON.stringify(rawCanvas)
      }
    });

    return res.json({
      message: 'Процедура успешно сохранена',
      procedure: {
        id: updated.id,
        name: updated.name,
        updated_at: updated.updated_at
      }
    });
  } catch (err) {
    console.error('Ошибка сохранения главной схемы:', err);

    return res.status(500).json({
      error: 'Не удалось сохранить схему'
    });
  }
});

// Переименование схемы.
router.patch('/:id', async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);

    if (id === null) {
      return res.status(400).json({
        error: 'Некорректный ID схемы'
      });
    }

    const name =
      typeof req.body?.name === 'string'
        ? req.body.name.trim()
        : '';

    if (!name) {
      return res.status(400).json({
        error: 'Название схемы не может быть пустым'
      });
    }

    const existing = await prisma.procedure.findUnique({
      where: { id }
    });

    if (!existing) {
      return res.status(404).json({
        error: 'Схема не найдена'
      });
    }

    const updated = await prisma.procedure.update({
      where: { id },
      data: { name }
    });

    return res.json({
      id: updated.id,
      name: updated.name,
      updated_at: updated.updated_at
    });
  } catch (err) {
    console.error('Ошибка переименования схемы:', err);

    return res.status(500).json({
      error: 'Не удалось переименовать схему'
    });
  }
});

// Загрузка вложенного графа по его React Flow ID.
router.get('/:id/graphs/:graphId', async (req, res) => {
  try {
    const procedureId = parsePositiveInt(req.params.id);
    const graphId = req.params.graphId;

    if (procedureId === null) {
      return res.status(400).json({
        error: 'Некорректный ID процедуры'
      });
    }

    const graph = await findGraphRecord(
      prisma,
      procedureId,
      graphId
    );

    if (!graph || graphId === 'root') {
      return res.status(404).json({
        error: 'Вложенная схема не найдена'
      });
    }

    const canvas = parseStoredCanvas(graph);

    if (!canvas) {
      return res.status(422).json({
        error: 'Данные вложенной схемы повреждены'
      });
    }

    return res.json({
      id: graph.id,
      name: graph.name,
      graph_id: graphId,
      raw_canvas_data: {
        nodes: canvas.nodes || [],
        edges: canvas.edges || []
      }
    });
  } catch (err) {
    console.error('Ошибка загрузки вложенной схемы:', err);

    return res.status(500).json({
      error: 'Не удалось загрузить вложенную схему'
    });
  }
});

// Сохранение или создание вложенного графа.
router.put('/:id/graphs/:graphId', async (req, res) => {
  try {
    const procedureId = parsePositiveInt(req.params.id);
    const graphId = req.params.graphId;
    const parentGraphId = req.body?.parent_id;

    const title =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim()
        : 'Вложенная операция';

    if (procedureId === null || !graphId || !parentGraphId) {
      return res.status(400).json({
        error: 'Не указаны ID процедуры, графа или родительского графа'
      });
    }

    const canvasResult = parseCanvasInput(
      req.body.raw_canvas_data
    );

    if (canvasResult.error) {
      return res.status(400).json({
        error: canvasResult.error
      });
    }

    const parent = await findGraphRecord(
      prisma,
      procedureId,
      parentGraphId
    );

    if (!parent) {
      return res.status(404).json({
        error: 'Родительская схема не найдена'
      });
    }

    const parentCanvas = parseStoredCanvas(parent);

    const operationExists = parentCanvas?.nodes?.some(
      node =>
        node.id === graphId &&
        node.type === 'nestedOperation'
    );

    if (!operationExists) {
      return res.status(400).json({
        error: 'В родительской схеме не найдена соответствующая вложенная операция'
      });
    }

    const existingChildren = await prisma.procedure.findMany({
      where: {
        parent_id: parent.id
      }
    });

    const existing = existingChildren.find(
      child => getGraphId(child) === graphId
    );

    const storedCanvas = {
      ...canvasResult.data,
      __graph: {
        graphId,
        title
      }
    };

    const data = {
      name: title,
      raw_canvas_data: JSON.stringify(storedCanvas)
    };

    const saved = existing
      ? await prisma.procedure.update({
          where: { id: existing.id },
          data
        })
      : await prisma.procedure.create({
          data: {
            ...data,
            parent_id: parent.id
          }
        });

    return res.json({
      message: 'Вложенная схема сохранена',
      id: saved.id,
      graph_id: graphId,
      updated_at: saved.updated_at
    });
  } catch (err) {
    console.error('Ошибка сохранения вложенной схемы:', err);

    return res.status(500).json({
      error: 'Не удалось сохранить вложенную схему'
    });
  }
});

// Получение одной процедуры.
router.get('/:id', async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);

    if (id === null) {
      return res.status(400).json({
        error: 'Некорректный ID процедуры'
      });
    }

    const procedure = await prisma.procedure.findUnique({
      where: { id },
      include: {
        sub_procedures: {
          select: {
            id: true,
            name: true,
            updated_at: true
          }
        }
      }
    });

    if (!procedure) {
      return res.status(404).json({
        error: 'Процедура не найдена'
      });
    }

    let rawCanvas = null;
    let eplanerReady = null;

    try {
      rawCanvas = JSON.parse(procedure.raw_canvas_data);
    } catch {
      rawCanvas = procedure.raw_canvas_data;
    }

    try {
      if (procedure.eplaner_ready_data) {
        eplanerReady = JSON.parse(
          procedure.eplaner_ready_data
        );
      }
    } catch {
      eplanerReady = procedure.eplaner_ready_data;
    }

    return res.json({
      id: procedure.id,
      name: procedure.name,
      parent_id: procedure.parent_id,
      raw_canvas_data: rawCanvas,
      eplaner_ready_data: eplanerReady,
      sub_procedures: procedure.sub_procedures,
      created_at: procedure.created_at,
      updated_at: procedure.updated_at
    });
  } catch (err) {
    console.error('Ошибка при загрузке процедуры:', err);

    return res.status(500).json({
      error: 'Не удалось загрузить процедуру'
    });
  }
});

// Создание или обновление процедуры через POST.
router.post('/', async (req, res) => {
  try {
    if (
      !req.body ||
      typeof req.body !== 'object' ||
      Array.isArray(req.body)
    ) {
      return res.status(400).json({
        error: 'Некорректное тело запроса'
      });
    }

    const { id, name, raw_canvas_data } = req.body;

    const hasParentField = Object.prototype.hasOwnProperty.call(
      req.body,
      'parent_id'
    );

    const rawParentId = req.body.parent_id;

    let numericId = null;

    if (id !== undefined && id !== null) {
      numericId = parsePositiveInt(id);

      if (numericId === null) {
        return res.status(400).json({
          error: 'Некорректный ID процедуры'
        });
      }
    }

    if (name !== undefined) {
      if (
        typeof name !== 'string' ||
        name.trim().length === 0
      ) {
        return res.status(400).json({
          error: 'Имя процедуры должно быть непустой строкой'
        });
      }
    }

    let parsedParentId;

    if (hasParentField && rawParentId !== undefined) {
      if (rawParentId === null) {
        parsedParentId = null;
      } else {
        parsedParentId = parsePositiveInt(rawParentId);

        if (parsedParentId === null) {
          return res.status(400).json({
            error: 'Некорректный parent_id'
          });
        }
      }
    }

    let parsedCanvas = null;

    if (raw_canvas_data !== undefined) {
      const canvasResult = parseCanvasInput(raw_canvas_data);

      if (canvasResult.error) {
        return res.status(400).json({
          error: canvasResult.error
        });
      }

      parsedCanvas = canvasResult.data;
    }

    const existing = numericId !== null
      ? await prisma.procedure.findUnique({
          where: { id: numericId }
        })
      : null;

    if (
      !existing &&
      (
        name === undefined ||
        typeof name !== 'string' ||
        name.trim().length === 0
      )
    ) {
      return res.status(400).json({
        error: 'Имя процедуры обязательно'
      });
    }

    if (
      parsedParentId !== undefined &&
      parsedParentId !== null
    ) {
      if (
        numericId !== null &&
        parsedParentId === numericId
      ) {
        return res.status(400).json({
          error: 'Процедура не может быть родителем самой себя'
        });
      }

      const parentProc = await prisma.procedure.findUnique({
        where: { id: parsedParentId }
      });

      if (!parentProc) {
        return res.status(400).json({
          error: 'Родительская процедура не найдена'
        });
      }

      if (existing) {
        const cycle = await hasHierarchyCycle(
          existing.id,
          parsedParentId
        );

        if (cycle) {
          return res.status(400).json({
            error: 'Обнаружена циклическая вложенность процедур'
          });
        }
      }
    }

    if (existing) {
      let effectiveCanvas = parsedCanvas;

      if (effectiveCanvas === null) {
        try {
          effectiveCanvas = JSON.parse(
            existing.raw_canvas_data
          );
        } catch {
          return res.status(422).json({
            error: 'Сохраненные данные схемы повреждены',
            code: 'ERR_INVALID_CANVAS_DATA'
          });
        }
      }

      const effectiveName =
        name !== undefined ? name.trim() : existing.name;

      const rawDataString = JSON.stringify(effectiveCanvas);

      const converted = convertToEPlaner({
        ...effectiveCanvas,
        procedureName:
          effectiveCanvas.procedureName || effectiveName
      });

      const convertedString = JSON.stringify(converted);

      const updateData = {
        name: effectiveName,
        raw_canvas_data: rawDataString,
        eplaner_ready_data: convertedString
      };

      if (hasParentField && rawParentId !== undefined) {
        updateData.parent_id = parsedParentId;
      }

      const updatedProcedure = await prisma.procedure.update({
        where: { id: existing.id },
        data: updateData
      });

      return res.status(200).json({
        message: 'Процедура успешно обновлена',
        procedure: {
          id: updatedProcedure.id,
          name: updatedProcedure.name,
          parent_id: updatedProcedure.parent_id,
          updated_at: updatedProcedure.updated_at,
          validation: converted.validation
        }
      });
    }

    const effectiveCanvas =
      parsedCanvas !== null
        ? parsedCanvas
        : { nodes: [], edges: [] };

    const effectiveName = name.trim();

    const rawDataString = JSON.stringify(effectiveCanvas);

    const converted = convertToEPlaner({
      ...effectiveCanvas,
      procedureName:
        effectiveCanvas.procedureName || effectiveName
    });

    const convertedString = JSON.stringify(converted);

    const createData = {
      name: effectiveName,
      raw_canvas_data: rawDataString,
      eplaner_ready_data: convertedString,
      parent_id:
        parsedParentId !== undefined
          ? parsedParentId
          : null
    };

    if (numericId !== null) {
      createData.id = numericId;
    }

    const createdProcedure = await prisma.procedure.create({
      data: createData
    });

    return res.status(201).json({
      message: 'Процедура успешно сохранена',
      procedure: {
        id: createdProcedure.id,
        name: createdProcedure.name,
        parent_id: createdProcedure.parent_id,
        updated_at: createdProcedure.updated_at,
        validation: converted.validation
      }
    });
  } catch (err) {
    console.error('Ошибка при сохранении процедуры:', err);

    return res.status(500).json({
      error: 'Не удалось сохранить процедуру'
    });
  }
});

// Удаление процедуры.
router.delete('/:id', async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);

    if (id === null) {
      return res.status(400).json({
        error: 'Некорректный ID процедуры'
      });
    }

    const existing = await prisma.procedure.findUnique({
      where: { id }
    });

    if (!existing) {
      return res.status(404).json({
        error: 'Процедура не найдена'
      });
    }

    await prisma.procedure.delete({
      where: { id }
    });

    return res.status(200).json({
      message: 'Процедура успешно удалена'
    });
  } catch (err) {
    console.error('Ошибка при удалении процедуры:', err);

    return res.status(500).json({
      error: 'Не удалось удалить процедуру'
    });
  }
});

// Экспорт процедуры в формат EPlaner RC1.
router.get('/:id/export', async (req, res) => {
  try {
    const id = parsePositiveInt(req.params.id);

    if (id === null) {
      return res.status(400).json({
        error: 'Некорректный ID процедуры'
      });
    }

    const procedure = await prisma.procedure.findUnique({
      where: { id }
    });

    if (!procedure) {
      return res.status(404).json({
        error: 'Процедура не найдена'
      });
    }

    let rawCanvas;

    try {
      rawCanvas = JSON.parse(procedure.raw_canvas_data);
    } catch {
      return res.status(422).json({
        error: 'Не удалось экспортировать процедуру',
        code: 'ERR_INVALID_CANVAS_DATA'
      });
    }

    if (
      !rawCanvas ||
      typeof rawCanvas !== 'object' ||
      Array.isArray(rawCanvas)
    ) {
      return res.status(422).json({
        error: 'Не удалось экспортировать процедуру',
        code: 'ERR_INVALID_CANVAS_DATA'
      });
    }

    const rootCanvasData = {
      nodes: rawCanvas.nodes || [],
      edges: rawCanvas.edges || []
    };

    let eplanerData;

    try {
      const nestedGraphs = await collectNestedGraphs(
        prisma,
        id
      );

      eplanerData = validateAndConvert(
        rootCanvasData,
        procedure.name,
        {
          graphId: 'root',
          nestedGraphs
        }
      );
    } catch (error) {
      console.error(
        'Ошибка проверки RC1 при экспорте:',
        error
      );

      return res.status(400).json({
        error:
          error.message ||
          'Схема содержит ошибки валидации',
        code: 'ERR_VALIDATION_FAILED',
        validation: error.validationErrors || []
      });
    }

    const asFile = req.query.download === 'true';

    if (asFile) {
      const filename =
        `${procedure.name.replace(/[^a-zA-Z0-9_\u0400-\u04FF]/g, '_')}_eplaner.json`;

      res.setHeader(
        'Content-Type',
        'application/json; charset=utf-8'
      );

      res.setHeader(
        'Content-Disposition',
        `attachment; filename="${encodeURIComponent(filename)}"`
      );

      return res.send(
        JSON.stringify(eplanerData, null, 2)
      );
    }

    return res.json(eplanerData);
  } catch (err) {
    console.error('Ошибка при экспорте процедуры:', err);

    return res.status(500).json({
      error: 'Не удалось экспортировать процедуру'
    });
  }
});

module.exports = router;
