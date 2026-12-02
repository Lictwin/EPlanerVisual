'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eplaner-import-test-'));
const testDbPath = path.join(testDbDir, 'test-import.db');
process.env.DB_PATH = testDbPath;

const { app, db } = require('./server');

after(() => {
    db.close();
    fs.rmSync(testDbDir, { recursive: true, force: true });
    delete process.env.DB_PATH;
});

const nestedExport = {
    schemaVersion: '2026.1',
    procedureCode: 'ImportedNestedProcess',
    algorithm: {
        type: 'SEQUENTIAL_FLOW',
        steps: [
            {
                id: 'start', sequenceOrder: 1, name: 'Старт', type: 'STEP',
                config: { action: 'START' }, nextElementId: 'operation'
            },
            {
                id: 'operation', sequenceOrder: 2, name: 'Вложенная операция', type: 'NESTED_OPERATION',
                referenceSubGraphId: 'operation', nextElementId: null,
                subGraph: {
                    id: 'operation', title: 'Вложенная операция',
                    algorithm: {
                        type: 'SEQUENTIAL_FLOW',
                        steps: [
                            { id: 'child_step', sequenceOrder: 1, name: 'Дочерний шаг', type: 'STEP', config: {}, nextElementId: 'child_transition' },
                            { id: 'child_transition', sequenceOrder: 2, type: 'TRANSITION', rules: { expression: 'ready' }, nextElementId: 'child_step_2' },
                            { id: 'child_step_2', sequenceOrder: 3, name: 'Завершение', type: 'STEP', config: {}, nextElementId: null }
                        ]
                    }
                }
            }
        ]
    }
};

test('POST /api/procedures/import атомарно импортирует корневой и вложенные графы', async () => {
    const response = await request(app)
        .post('/api/procedures/import')
        .send({ document: nestedExport, fileName: 'process.json' });

    assert.equal(response.status, 201);
    assert.equal(response.body.name, 'ImportedNestedProcess');
    assert.equal(response.body.importedGraphs, 1);

    const root = await request(app).get(`/api/procedures/${response.body.id}`);
    assert.equal(root.status, 200);
    assert.equal(root.body.raw_canvas_data.nodes.length, 2);
    assert.equal(root.body.raw_canvas_data.edges.length, 1);

    const child = await request(app)
        .get(`/api/procedures/${response.body.id}/graphs/operation`);
    assert.equal(child.status, 200);
    assert.equal(child.body.title, 'Вложенная операция');
    assert.equal(child.body.raw_canvas_data.nodes.length, 3);
    assert.equal(child.body.raw_canvas_data.edges.length, 2);
});

test('POST /api/procedures/import отклоняет некорректные данные без частичного сохранения процедуры', async () => {
    const before = db.prepare('SELECT COUNT(*) AS count FROM procedures').get().count;
    const response = await request(app)
        .post('/api/procedures/import')
        .send({ document: { procedureCode: 'Broken', algorithm: { steps: [{ id: 'step', type: 'STEP', nextElementId: 'unknown' }] } } });

    assert.equal(response.status, 400);
    assert.equal(response.body.code, 'ERR_REFERENCE_NOT_FOUND');
    const afterCount = db.prepare('SELECT COUNT(*) AS count FROM procedures').get().count;
    assert.equal(afterCount, before);
});

test('POST /api/procedures/import принимает исходный JSON React Flow', async () => {
    const response = await request(app)
        .post('/api/procedures/import')
        .send({
            fileName: 'raw-backup.json',
            document: {
                nodes: [{ id: 'raw-step', type: 'technologicalStep', data: { title: 'Восстановленный шаг' } }],
                edges: []
            }
        });

    assert.equal(response.status, 201);
    assert.equal(response.body.name, 'raw-backup');
    const loaded = await request(app).get(`/api/procedures/${response.body.id}`);
    assert.equal(loaded.body.raw_canvas_data.nodes[0].data.title, 'Восстановленный шаг');
});


test('POST /api/procedures/import отменяет сохранение корня и вложенных графов при ошибке вставки дочернего графа', async () => {
    const before = db.prepare('SELECT COUNT(*) AS count FROM procedures').get().count;
    const nestedBefore = db.prepare('SELECT COUNT(*) AS count FROM nested_graphs').get().count;
    db.exec(`
        CREATE TRIGGER fail_nested_graph_insert
        BEFORE INSERT ON nested_graphs
        WHEN NEW.graph_id = 'operation'
        BEGIN
            SELECT RAISE(ABORT, 'контролируемая ошибка теста');
        END;
    `);

    const response = await request(app).post('/api/procedures/import').send({
        document: {
            procedureCode: 'RollbackProcedure',
            algorithm: {
                type: 'SEQUENTIAL_FLOW',
                steps: [
                    { id: 'root_step', type: 'STEP', name: 'Старт', nextElementId: 'root_transition' },
                    { id: 'root_transition', type: 'TRANSITION', rules: { expression: 'ready' }, nextElementId: 'operation' },
                    {
                        id: 'operation', name: 'Дочерняя операция', type: 'NESTED_OPERATION',
                        referenceSubGraphId: 'operation', nextElementId: null,
                        subGraph: { id: 'operation', title: 'Дочерняя операция', algorithm: {
                            type: 'SEQUENTIAL_FLOW', steps: [
                                { id: 's1', type: 'STEP', name: 'Шаг 1', nextElementId: 't1' },
                                { id: 't1', type: 'TRANSITION', rules: { expression: 'ready' }, nextElementId: 's2' },
                                { id: 's2', type: 'STEP', name: 'Шаг 2', nextElementId: null }
                            ]
                        } }
                    }
                ]
            }
        }
    });

    assert.equal(response.status, 500);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM procedures').get().count, before);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM nested_graphs').get().count, nestedBefore);
    db.exec('DROP TRIGGER fail_nested_graph_insert');
});
