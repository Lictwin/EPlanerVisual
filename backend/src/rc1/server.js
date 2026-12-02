
const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');
const path = require('path');
const { validateAndConvert } = require('./eplanerConverter');
const { importEplanerDocument, ImportFormatError } = require('./eplanerImporter');
const BACKEND_RELEASE = require('./release');

const app = express();
app.use(cors());
app.use(express.json({ limit: '26mb' }));

// Тесты могут указать отдельную временную базу через DB_PATH.
// В обычном запуске используется backend/eplaner.db.
const dbPath = process.env.DB_PATH || path.join(__dirname, 'eplaner.db');
const db = new Database(dbPath);
db.pragma('foreign_keys = ON');

// Основные схемы.
db.exec(`
    CREATE TABLE IF NOT EXISTS procedures (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        raw_canvas_data TEXT NOT NULL,
        eplaner_ready_data TEXT,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
`);

// Вложенные схемы.
db.exec(`
    CREATE TABLE IF NOT EXISTS nested_graphs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        procedure_id INTEGER NOT NULL,
        graph_id TEXT NOT NULL,
        parent_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        title TEXT NOT NULL,
        raw_canvas_data TEXT NOT NULL,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,

        FOREIGN KEY (procedure_id)
            REFERENCES procedures(id)
            ON DELETE CASCADE,

        UNIQUE (procedure_id, graph_id)
    )
`);

// Миграции для уже существующей базы.
const columns = db.prepare('PRAGMA table_info(procedures)').all();
const columnNames = columns.map(column => column.name);

if (!columnNames.includes('eplaner_ready_data')) {
    db.exec('ALTER TABLE procedures ADD COLUMN eplaner_ready_data TEXT');
}

if (!columnNames.includes('updated_at')) {
    db.exec('ALTER TABLE procedures ADD COLUMN updated_at DATETIME');
}

function parseProcedure(row) {
    return {
        id: row.id,
        name: row.name,
        created_at: row.created_at,
        raw_canvas_data: JSON.parse(row.raw_canvas_data),
        eplaner_ready_data: row.eplaner_ready_data
            ? JSON.parse(row.eplaner_ready_data)
            : null
    };
}

function validateCanvasData(data) {
    return (
        data &&
        Array.isArray(data.nodes) &&
        Array.isArray(data.edges)
    );
}

function createApiError(statusCode, code, message) {
    const error = new Error(message);
    error.statusCode = statusCode;
    error.code = code;
    return error;
}

function normalizeNestedGraphSnapshot(rootCanvasData, inputGraphs) {
    if (!Array.isArray(inputGraphs)) {
        throw createApiError(400, 'ERR_INVALID_EXPORT_SNAPSHOT', 'Для экспорта необходимо передать массив nested_graphs.');
    }
    if (inputGraphs.length > 500) {
        throw createApiError(400, 'ERR_IMPORT_LIMIT', 'В документе слишком много вложенных схем (максимум 500).');
    }

    const graphById = new Map();
    const normalized = inputGraphs.map((graph, index) => {
        if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
            throw createApiError(400, 'ERR_INVALID_NESTED_GRAPH', `Некорректная запись вложенной схемы №${index + 1}.`);
        }
        const graphId = graph.graph_id;
        const parentId = graph.parent_id;
        const operationId = graph.operation_id;
        if (typeof graphId !== 'string' || !graphId.trim() || graphId === 'root') {
            throw createApiError(400, 'ERR_INVALID_NESTED_GRAPH_ID', `У вложенной схемы №${index + 1} некорректный graph_id.`);
        }
        if (typeof parentId !== 'string' || !parentId.trim() || typeof operationId !== 'string' || !operationId.trim()) {
            throw createApiError(400, 'ERR_INVALID_NESTED_GRAPH', `Для вложенной схемы "${graphId}" не заданы parent_id или operation_id.`);
        }
        if (graphId !== operationId) {
            throw createApiError(400, 'ERR_INVALID_PARENT_OPERATION', `graph_id "${graphId}" должен совпадать с ID вложенной операции "${operationId}".`);
        }
        if (!validateCanvasData(graph.raw_canvas_data)) {
            throw createApiError(400, 'ERR_INVALID_CANVAS_DATA', `Во вложенной схеме "${graphId}" должны присутствовать массивы nodes и edges.`);
        }
        if (graph.raw_canvas_data.nodes.length > 5000 || graph.raw_canvas_data.edges.length > 10000) {
            throw createApiError(400, 'ERR_IMPORT_LIMIT', `Во вложенной схеме "${graphId}" превышен допустимый размер.`);
        }
        if (graphById.has(graphId)) {
            throw createApiError(400, 'ERR_DUPLICATE_NESTED_GRAPH', `Повторяется graph_id "${graphId}".`);
        }
        const normalizedGraph = {
            graph_id: graphId,
            parent_id: parentId,
            operation_id: operationId,
            title: typeof graph.title === 'string' && graph.title.trim() ? graph.title.trim() : 'Вложенная операция',
            raw_canvas_data: graph.raw_canvas_data
        };
        graphById.set(graphId, normalizedGraph);
        return normalizedGraph;
    });

    const canvasByGraphId = new Map([['root', rootCanvasData]]);
    for (const graph of normalized) canvasByGraphId.set(graph.graph_id, graph.raw_canvas_data);

    for (const graph of normalized) {
        const parentCanvas = canvasByGraphId.get(graph.parent_id);
        if (!parentCanvas) {
            throw createApiError(400, 'ERR_PARENT_GRAPH_NOT_FOUND', `Не найден родительский граф "${graph.parent_id}" для "${graph.graph_id}".`);
        }
        const operation = parentCanvas.nodes.find(node => node && node.id === graph.operation_id);
        if (!operation || operation.type !== 'nestedOperation') {
            throw createApiError(400, 'ERR_INVALID_PARENT_OPERATION', `В графе "${graph.parent_id}" отсутствует вложенная операция "${graph.operation_id}".`);
        }
    }

    // Проверяем цепочки родителей, отсутствие циклов и предельную глубину.
    for (const graph of normalized) {
        const visited = new Set([graph.graph_id]);
        let parentId = graph.parent_id;
        let depth = 1;
        while (parentId !== 'root') {
            if (visited.has(parentId)) {
                throw createApiError(400, 'ERR_NESTED_GRAPH_CYCLE', `Обнаружен цикл во вложенности графов около "${parentId}".`);
            }
            visited.add(parentId);
            const parent = graphById.get(parentId);
            if (!parent) {
                throw createApiError(400, 'ERR_PARENT_GRAPH_NOT_FOUND', `Не найден родительский граф "${parentId}".`);
            }
            depth += 1;
            if (depth > 32) {
                throw createApiError(400, 'ERR_IMPORT_DEPTH_LIMIT', 'Превышена максимальная глубина вложенности (32 уровня).');
            }
            parentId = parent.parent_id;
        }
    }

    // Проверяем полноту и отсутствие лишних вложенных графов.
    for (const [parentGraphId, canvas] of canvasByGraphId) {
        for (const node of canvas.nodes) {
            if (node?.type !== 'nestedOperation') continue;
            const child = graphById.get(node.id);
            if (!child) {
                throw createApiError(400, 'ERR_MISSING_SUBGRAPH', `Для вложенной операции "${node.data?.title || node.id}" не передан дочерний граф.`);
            }
            if (child.parent_id !== parentGraphId || child.operation_id !== node.id) {
                throw createApiError(400, 'ERR_SUBGRAPH_PARENT_MISMATCH', `Дочерний граф "${node.id}" привязан к неверной родительской операции.`);
            }
        }
    }

    return normalized;
}

function loadNestedGraphsFromDatabase(procedureId) {
    return db.prepare(`
        SELECT graph_id, parent_id, operation_id, title, raw_canvas_data
        FROM nested_graphs
        WHERE procedure_id = ?
        ORDER BY id ASC
    `).all(procedureId).map(graph => ({
        ...graph,
        raw_canvas_data: JSON.parse(graph.raw_canvas_data)
    }));
}

// Эндпоинт состояния позволяет проверить, какая версия сервера запущена.
app.get('/api/health', (_req, res) => {
    res.json({
        status: 'ok',
        service: 'eplaner-backend',
        release: BACKEND_RELEASE
    });
});

// Получить список основных схем.
app.get('/api/procedures', (req, res) => {
    try {
        const rows = db.prepare(`
            SELECT id, name, created_at,
                   length(raw_canvas_data) AS data_size
            FROM procedures
            ORDER BY id DESC
        `).all();

        res.json(rows);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Получить основную схему.
app.get('/api/procedures/:id', (req, res) => {
    try {
        const row = db.prepare(
            'SELECT * FROM procedures WHERE id = ?'
        ).get(Number(req.params.id));

        if (!row) {
            return res.status(404).json({ error: 'Схема не найдена' });
        }

        res.json(parseProcedure(row));
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Создать основную схему.
app.post('/api/procedures', (req, res) => {
    try {
        const name = typeof req.body.name === 'string'
            ? req.body.name.trim()
            : '';

        const rawCanvasData = req.body.raw_canvas_data;

        if (!name) {
            return res.status(400).json({ error: 'Укажите название схемы' });
        }

        if (!validateCanvasData(rawCanvasData)) {
            return res.status(400).json({
                error: 'Нужны массивы nodes и edges'
            });
        }

        const result = db.prepare(`
            INSERT INTO procedures (name, raw_canvas_data)
            VALUES (?, ?)
        `).run(name, JSON.stringify(rawCanvasData));

        res.status(201).json({
            id: Number(result.lastInsertRowid),
            name,
            message: 'Схема создана'
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Импортировать JSON как новую процедуру. Импорт выполняется одной SQLite-транзакцией:
// либо сохраняется корневая схема вместе со всеми вложенными графами, либо ничего.
app.post('/api/procedures/import', (req, res) => {
    try {
        const document = req.body?.document ?? req.body?.json ?? req.body;
        const imported = importEplanerDocument(
            document,
            typeof req.body?.fileName === 'string' ? req.body.fileName : ''
        );
        const requestedName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
        const name = requestedName || imported.name;

        if (!name) {
            return res.status(400).json({ error: 'Не удалось определить название импортируемой схемы' });
        }

        const insertProcedure = db.prepare(`
            INSERT INTO procedures (name, raw_canvas_data)
            VALUES (?, ?)
        `);
        const insertNestedGraph = db.prepare(`
            INSERT INTO nested_graphs (
                procedure_id, graph_id, parent_id, operation_id, title, raw_canvas_data
            ) VALUES (?, ?, ?, ?, ?, ?)
        `);

        const createImported = db.transaction(() => {
            const result = insertProcedure.run(name, JSON.stringify(imported.rootCanvasData));
            const procedureId = Number(result.lastInsertRowid);

            for (const graph of imported.nestedGraphs) {
                insertNestedGraph.run(
                    procedureId,
                    graph.graph_id,
                    graph.parent_id,
                    graph.operation_id,
                    graph.title,
                    JSON.stringify(graph.raw_canvas_data)
                );
            }

            return procedureId;
        });

        const id = createImported();
        res.status(201).json({
            id,
            name,
            importedGraphs: imported.nestedGraphs.length,
            message: 'Схема и вложенные графы импортированы'
        });
    } catch (error) {
        const status = error instanceof ImportFormatError ? 400 : 500;
        res.status(status).json({
            error: error instanceof Error ? error.message : 'Ошибка импорта JSON',
            code: error?.code || 'ERR_IMPORT_FAILED'
        });
    }
});

// Обновить основную схему.
app.put('/api/procedures/:id', (req, res) => {
    try {
        const id = Number(req.params.id);
        const name = typeof req.body.name === 'string'
            ? req.body.name.trim()
            : '';

        const rawCanvasData = req.body.raw_canvas_data;

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ error: 'Некорректный ID схемы' });
        }

        if (!name) {
            return res.status(400).json({ error: 'Укажите название схемы' });
        }

        if (!validateCanvasData(rawCanvasData)) {
            return res.status(400).json({
                error: 'Нужны массивы nodes и edges'
            });
        }

        const result = db.prepare(`
            UPDATE procedures
            SET name = ?,
                raw_canvas_data = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `).run(name, JSON.stringify(rawCanvasData), id);

        if (result.changes === 0) {
            return res.status(404).json({ error: 'Схема не найдена' });
        }

        res.json({
            id,
            name,
            message: 'Изменения сохранены'
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Изменить название основной схемы.
app.patch('/api/procedures/:id', (req, res) => {
    try {
        const id = Number(req.params.id);
        const name = typeof req.body.name === 'string'
            ? req.body.name.trim()
            : '';

        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ error: 'Некорректный ID схемы' });
        }

        if (!name) {
            return res.status(400).json({
                error: 'Название не может быть пустым'
            });
        }

        const result = db.prepare(`
            UPDATE procedures
            SET name = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `).run(name, id);

        if (result.changes === 0) {
            return res.status(404).json({ error: 'Схема не найдена' });
        }

        res.json({ id, name, message: 'Название изменено' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Получить содержимое вложенной схемы.
app.get('/api/procedures/:id/graphs/:graphId', (req, res) => {
    try {
        const procedureId = Number(req.params.id);
        const graphId = req.params.graphId;

        const graph = db.prepare(`
            SELECT graph_id, parent_id, operation_id,
                   title, raw_canvas_data
            FROM nested_graphs
            WHERE procedure_id = ? AND graph_id = ?
        `).get(procedureId, graphId);

        if (!graph) {
            return res.status(404).json({
                error: 'Вложенная схема не найдена'
            });
        }

        res.json({
            graph_id: graph.graph_id,
            parent_id: graph.parent_id,
            operation_id: graph.operation_id,
            title: graph.title,
            raw_canvas_data: JSON.parse(graph.raw_canvas_data)
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Сохранить или обновить вложенную схему после проверки всей цепочки родителей.
app.put('/api/procedures/:id/graphs/:graphId', (req, res) => {
    try {
        const procedureId = Number(req.params.id);
        const graphId = req.params.graphId;
        const { parent_id, operation_id, title, raw_canvas_data } = req.body ?? {};

        if (!Number.isInteger(procedureId) || procedureId <= 0) {
            return res.status(400).json({ error: 'Некорректный ID процедуры', code: 'ERR_INVALID_PROCEDURE_ID' });
        }
        if (typeof graphId !== 'string' || !graphId.trim() || typeof parent_id !== 'string' || !parent_id.trim() || typeof operation_id !== 'string' || !operation_id.trim()) {
            return res.status(400).json({ error: 'Не указаны graph_id, parent_id или operation_id', code: 'ERR_INVALID_NESTED_GRAPH' });
        }
        if (graphId !== operation_id) {
            return res.status(400).json({ error: 'graph_id должен совпадать с ID родительской вложенной операции', code: 'ERR_INVALID_PARENT_OPERATION' });
        }
        if (!validateCanvasData(raw_canvas_data)) {
            return res.status(400).json({ error: 'Нужны массивы nodes и edges', code: 'ERR_INVALID_CANVAS_DATA' });
        }

        const saveNestedGraph = db.transaction(() => {
            const procedure = db.prepare('SELECT id, raw_canvas_data FROM procedures WHERE id = ?').get(procedureId);
            if (!procedure) {
                throw createApiError(404, 'ERR_PROCEDURE_NOT_FOUND', 'Основная схема не найдена');
            }

            const existingRows = db.prepare(`
                SELECT graph_id, parent_id, operation_id, title, raw_canvas_data
                FROM nested_graphs WHERE procedure_id = ?
            `).all(procedureId);
            const existingById = new Map(existingRows.map(row => [row.graph_id, row]));

            let parentCanvas;
            if (parent_id === 'root') {
                parentCanvas = JSON.parse(procedure.raw_canvas_data);
            } else {
                const parentGraph = existingById.get(parent_id);
                if (!parentGraph) {
                    throw createApiError(400, 'ERR_PARENT_GRAPH_NOT_FOUND', `Родительский граф "${parent_id}" не найден.`);
                }
                parentCanvas = JSON.parse(parentGraph.raw_canvas_data);
            }

            if (!validateCanvasData(parentCanvas)) {
                throw createApiError(400, 'ERR_INVALID_PARENT_GRAPH', 'Данные родительского графа повреждены.');
            }
            const parentOperation = parentCanvas.nodes.find(node => node && node.id === operation_id);
            if (!parentOperation || parentOperation.type !== 'nestedOperation') {
                throw createApiError(400, 'ERR_INVALID_PARENT_OPERATION', `В родительском графе не найдена вложенная операция "${operation_id}".`);
            }

            const visited = new Set([graphId]);
            let currentParentId = parent_id;
            let depth = 1;
            while (currentParentId !== 'root') {
                if (visited.has(currentParentId)) {
                    throw createApiError(400, 'ERR_NESTED_GRAPH_CYCLE', `Обнаружен цикл во вложенности около "${currentParentId}".`);
                }
                visited.add(currentParentId);
                const parentRow = existingById.get(currentParentId);
                if (!parentRow) {
                    throw createApiError(400, 'ERR_PARENT_GRAPH_NOT_FOUND', `Родительский граф "${currentParentId}" не найден.`);
                }
                depth += 1;
                if (depth > 32) {
                    throw createApiError(400, 'ERR_IMPORT_DEPTH_LIMIT', 'Превышена максимальная глубина вложенности (32 уровня).');
                }
                const ancestorParentId = parentRow.parent_id;
                const ancestorCanvas = ancestorParentId === 'root'
                    ? JSON.parse(procedure.raw_canvas_data)
                    : (() => {
                        const ancestor = existingById.get(ancestorParentId);
                        return ancestor ? JSON.parse(ancestor.raw_canvas_data) : null;
                    })();
                if (!validateCanvasData(ancestorCanvas)) {
                    throw createApiError(400, 'ERR_PARENT_GRAPH_NOT_FOUND', `Не найден родительский граф "${ancestorParentId}".`);
                }
                const ancestorOperation = ancestorCanvas.nodes.find(node => node && node.id === parentRow.operation_id);
                if (!ancestorOperation || ancestorOperation.type !== 'nestedOperation') {
                    throw createApiError(400, 'ERR_INVALID_PARENT_OPERATION', `Родительская операция "${parentRow.operation_id}" не найдена.`);
                }
                currentParentId = ancestorParentId;
            }

            // Перемещение существующего графа не должно делать его потомков глубже 32 уровней.
            const childrenByParent = new Map();
            for (const row of existingRows) {
                if (row.graph_id === graphId) continue;
                const children = childrenByParent.get(row.parent_id) ?? [];
                children.push(row.graph_id);
                childrenByParent.set(row.parent_id, children);
            }
            const descendantQueue = [{ id: graphId, depth }];
            const descendantVisited = new Set([graphId]);
            for (let queueIndex = 0; queueIndex < descendantQueue.length; queueIndex += 1) {
                const current = descendantQueue[queueIndex];
                for (const childId of childrenByParent.get(current.id) ?? []) {
                    if (descendantVisited.has(childId)) {
                        throw createApiError(400, 'ERR_NESTED_GRAPH_CYCLE', `Обнаружен цикл среди потомков графа "${graphId}".`);
                    }
                    descendantVisited.add(childId);
                    const childDepth = current.depth + 1;
                    if (childDepth > 32) {
                        throw createApiError(400, 'ERR_IMPORT_DEPTH_LIMIT', 'Перемещение графа превышает максимальную глубину вложенности (32 уровня).');
                    }
                    descendantQueue.push({ id: childId, depth: childDepth });
                }
            }

            const graphTitle = typeof title === 'string' && title.trim() ? title.trim() : 'Вложенная операция';
            db.prepare(`
                INSERT INTO nested_graphs (
                    procedure_id, graph_id, parent_id, operation_id, title, raw_canvas_data
                ) VALUES (?, ?, ?, ?, ?, ?)
                ON CONFLICT(procedure_id, graph_id)
                DO UPDATE SET
                    parent_id = excluded.parent_id,
                    operation_id = excluded.operation_id,
                    title = excluded.title,
                    raw_canvas_data = excluded.raw_canvas_data,
                    updated_at = CURRENT_TIMESTAMP
            `).run(procedureId, graphId, parent_id, operation_id, graphTitle, JSON.stringify(raw_canvas_data));
            return graphTitle;
        });

        const graphTitle = saveNestedGraph();
        res.json({ graph_id: graphId, title: graphTitle, message: 'Вложенная схема сохранена' });
    } catch (error) {
        const status = error.statusCode || 500;
        res.status(status).json({
            error: error.message,
            ...(error.code ? { code: error.code } : {})
        });
    }
});

// Экспорт основной схемы и всех вложенных графов из единого согласованного snapshot.
app.post('/api/procedures/:id/export', (req, res) => {
    try {
        const id = Number(req.params.id);
        if (!Number.isInteger(id) || id <= 0) {
            return res.status(400).json({ error: 'Некорректный ID схемы', code: 'ERR_INVALID_PROCEDURE_ID' });
        }

        const row = db.prepare('SELECT * FROM procedures WHERE id = ?').get(id);
        if (!row) {
            return res.status(404).json({ error: 'Схема не найдена', code: 'ERR_PROCEDURE_NOT_FOUND' });
        }

        const hasRootSnapshot = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'raw_canvas_data');
        const hasNestedSnapshot = Object.prototype.hasOwnProperty.call(req.body ?? {}, 'nested_graphs');
        let rawCanvasData;
        let nestedGraphs;
        const snapshotProvided = hasRootSnapshot || hasNestedSnapshot;

        if (snapshotProvided) {
            if (!hasRootSnapshot || !validateCanvasData(req.body.raw_canvas_data) || !hasNestedSnapshot || !Array.isArray(req.body.nested_graphs)) {
                throw createApiError(400, 'ERR_INVALID_EXPORT_SNAPSHOT', 'Для экспорта передайте raw_canvas_data и полный массив nested_graphs.');
            }
            rawCanvasData = req.body.raw_canvas_data;
            nestedGraphs = normalizeNestedGraphSnapshot(rawCanvasData, req.body.nested_graphs);
        } else {
            // Совместимый сценарий: если клиент не передал snapshot вообще,
            // читаем корневой и все дочерние графы только из одной базы данных.
            rawCanvasData = JSON.parse(row.raw_canvas_data);
            nestedGraphs = normalizeNestedGraphSnapshot(rawCanvasData, loadNestedGraphsFromDatabase(id));
        }

        const exportData = validateAndConvert(rawCanvasData, row.name, {
            graphId: 'root',
            nestedGraphs
        });

        const persistSnapshot = db.transaction(() => {
            if (snapshotProvided) {
                db.prepare(`
                    UPDATE procedures
                    SET raw_canvas_data = ?, eplaner_ready_data = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                `).run(JSON.stringify(rawCanvasData), JSON.stringify(exportData), id);

                const graphIds = nestedGraphs.map(graph => graph.graph_id);
                if (graphIds.length > 0) {
                    const placeholders = graphIds.map(() => '?').join(', ');
                    db.prepare(`DELETE FROM nested_graphs WHERE procedure_id = ? AND graph_id NOT IN (${placeholders})`).run(id, ...graphIds);
                } else {
                    db.prepare('DELETE FROM nested_graphs WHERE procedure_id = ?').run(id);
                }
                const upsertGraph = db.prepare(`
                    INSERT INTO nested_graphs (
                        procedure_id, graph_id, parent_id, operation_id, title, raw_canvas_data
                    ) VALUES (?, ?, ?, ?, ?, ?)
                    ON CONFLICT(procedure_id, graph_id)
                    DO UPDATE SET
                        parent_id = excluded.parent_id,
                        operation_id = excluded.operation_id,
                        title = excluded.title,
                        raw_canvas_data = excluded.raw_canvas_data,
                        updated_at = CURRENT_TIMESTAMP
                `);
                for (const graph of nestedGraphs) {
                    upsertGraph.run(id, graph.graph_id, graph.parent_id, graph.operation_id, graph.title, JSON.stringify(graph.raw_canvas_data));
                }
            } else {
                db.prepare(`
                    UPDATE procedures
                    SET eplaner_ready_data = ?, updated_at = CURRENT_TIMESTAMP
                    WHERE id = ?
                `).run(JSON.stringify(exportData), id);
            }
        });
        persistSnapshot();

        const filename = `${row.name.replace(/[^a-zA-Z0-9_-]/g, '_') || 'procedure'}.json`;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        res.send(JSON.stringify(exportData, null, 2));
    } catch (error) {
        if (error.validationErrors) {
            return res.status(400).json({
                error: 'Схема не прошла проверку',
                validationErrors: error.validationErrors
            });
        }
        const status = error.statusCode || (error instanceof ImportFormatError ? 400 : 500);
        res.status(status).json({
            error: error.message,
            ...(error.code ? { code: error.code } : {})
        });
    }
});

// Удалить основную схему вместе со всеми её вложенными схемами.
app.delete('/api/procedures/:id', (req, res) => {
    try {
        const result = db.prepare(
            'DELETE FROM procedures WHERE id = ?'
        ).run(Number(req.params.id));

        if (result.changes === 0) {
            return res.status(404).json({ error: 'Схема не найдена' });
        }

        res.json({ message: 'Схема удалена' });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

const PORT = Number(process.env.PORT || 3001);
let server = null;

// Запускаем HTTP-сервер только при прямом запуске файла.
// При импорте из тестов экспортируем приложение без открытия порта.
if (require.main === module) {
    server = app.listen(PORT, () => {
        console.log(`Бэкенд запущен на http://localhost:${PORT}`);
    });
}

module.exports = { app, db, server };
