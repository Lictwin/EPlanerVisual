
const express = require('express');
const cors = require('cors');
const Database = require('better-sqlite3');
const path = require('path');
const { validateAndConvert } = require('../converter/eplanerConverterRC1');
const { importEplanerDocument, ImportFormatError } = require('../converter/eplanerImporterRC1');
const app = express();
app.use(cors());
app.use(express.json({ limit: '26mb' }));

// Tests can point SQLite to an isolated temporary database via DB_PATH.
// Normal development/production runs continue using backend/eplaner.db.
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

// Health endpoint makes it possible to confirm which backend instance is running.
app.get('/api/health', (_req, res) => {
    res.json({
        status: 'ok',
        service: 'eplaner-backend',
        release: 'eplaner-final-2026.11.29.2'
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

// Сохранить или обновить вложенную схему.
app.put('/api/procedures/:id/graphs/:graphId', (req, res) => {
    try {
        const procedureId = Number(req.params.id);
        const graphId = req.params.graphId;

        const {
            parent_id,
            operation_id,
            title,
            raw_canvas_data
        } = req.body;

        if (!Number.isInteger(procedureId) || procedureId <= 0) {
            return res.status(400).json({ error: 'Некорректный ID процедуры' });
        }

        if (!graphId || !parent_id || !operation_id) {
            return res.status(400).json({
                error: 'Не указаны graph_id, parent_id или operation_id'
            });
        }

        if (!validateCanvasData(raw_canvas_data)) {
            return res.status(400).json({
                error: 'Нужны массивы nodes и edges'
            });
        }

        const procedure = db.prepare(
            'SELECT id FROM procedures WHERE id = ?'
        ).get(procedureId);

        if (!procedure) {
            return res.status(404).json({ error: 'Основная схема не найдена' });
        }

        const graphTitle = typeof title === 'string' && title.trim()
            ? title.trim()
            : 'Вложенная операция';

        db.prepare(`
            INSERT INTO nested_graphs (
                procedure_id,
                graph_id,
                parent_id,
                operation_id,
                title,
                raw_canvas_data
            )
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(procedure_id, graph_id)
            DO UPDATE SET
                parent_id = excluded.parent_id,
                operation_id = excluded.operation_id,
                title = excluded.title,
                raw_canvas_data = excluded.raw_canvas_data,
                updated_at = CURRENT_TIMESTAMP
        `).run(
            procedureId,
            graphId,
            parent_id,
            operation_id,
            graphTitle,
            JSON.stringify(raw_canvas_data)
        );

        res.json({
            graph_id: graphId,
            message: 'Вложенная схема сохранена'
        });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// Экспорт основной схемы в JSON для EPlaner.
app.post('/api/procedures/:id/export', (req, res) => {
    try {
        const id = Number(req.params.id);

        const row = db.prepare(
            'SELECT * FROM procedures WHERE id = ?'
        ).get(id);

        if (!row) {
            return res.status(404).json({ error: 'Схема не найдена' });
        }

        // Фронтенд передаёт актуальное состояние корневого холста при экспорте.
        // Если тело запроса пустое (например, при прямом вызове API), используем БД.
        const requestCanvasData = req.body?.raw_canvas_data;
        const rawCanvasData = validateCanvasData(requestCanvasData)
            ? requestCanvasData
            : JSON.parse(row.raw_canvas_data);

        // Загружаем все дочерние графы этой процедуры. Конвертер сам
        // выбирает дочерний граф по ID узла nestedOperation и parent_id.
        const nestedGraphs = db.prepare(`
            SELECT graph_id, parent_id, operation_id, title, raw_canvas_data
            FROM nested_graphs
            WHERE procedure_id = ?
            ORDER BY id ASC
        `).all(id).map(graph => ({
            ...graph,
            raw_canvas_data: JSON.parse(graph.raw_canvas_data)
        }));

        const exportData = validateAndConvert(
            rawCanvasData,
            row.name,
            {
                graphId: 'root',
                nestedGraphs
            }
        );

        // Сохраняем ту же версию корневого графа, на основе которой построен экспорт.
        db.prepare(`
            UPDATE procedures
            SET raw_canvas_data = ?,
                eplaner_ready_data = ?,
                updated_at = CURRENT_TIMESTAMP
            WHERE id = ?
        `).run(
            JSON.stringify(rawCanvasData),
            JSON.stringify(exportData),
            id
        );

        const filename = `${row.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`;

        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader(
            'Content-Disposition',
            `attachment; filename="${filename}"`
        );

        res.send(JSON.stringify(exportData, null, 2));
    } catch (error) {
        if (error.validationErrors) {
            return res.status(400).json({
                error: 'Схема не прошла проверку',
                validationErrors: error.validationErrors
            });
        }

        res.status(500).json({ error: error.message });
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

// Start listening only when this file is launched directly with `node server.js`.
// When imported by node:test/supertest, export the app without opening a port.
if (require.main === module) {
    server = app.listen(PORT, () => {
        console.log(`Бэкенд запущен на http://localhost:${PORT}`);
    });
}

module.exports = { app, db, server };
