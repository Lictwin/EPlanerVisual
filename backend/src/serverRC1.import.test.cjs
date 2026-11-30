'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');

const testDbPath = path.join(__dirname, 'test-import.db');
process.env.DB_PATH = testDbPath;

const { app, db } = require('./rc1/server');

after(() => {
    db.close();
    if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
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

test('POST /api/procedures/import imports root and nested graphs in one operation', async () => {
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

test('POST /api/procedures/import rejects invalid content without inserting a partial procedure', async () => {
    const before = db.prepare('SELECT COUNT(*) AS count FROM procedures').get().count;
    const response = await request(app)
        .post('/api/procedures/import')
        .send({ document: { procedureCode: 'Broken', algorithm: { steps: [{ id: 'step', type: 'STEP', nextElementId: 'unknown' }] } } });

    assert.equal(response.status, 400);
    assert.equal(response.body.code, 'ERR_REFERENCE_NOT_FOUND');
    const afterCount = db.prepare('SELECT COUNT(*) AS count FROM procedures').get().count;
    assert.equal(afterCount, before);
});

test('POST /api/procedures/import accepts raw React Flow JSON', async () => {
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
