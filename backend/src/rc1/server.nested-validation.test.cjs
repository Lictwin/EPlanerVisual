'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eplaner-nested-validation-test-'));
const testDbPath = path.join(testDbDir, 'nested.db');
process.env.DB_PATH = testDbPath;

const { app, db } = require('./server');

after(() => {
    db.close();
    fs.rmSync(testDbDir, { recursive: true, force: true });
    delete process.env.DB_PATH;
});


async function createProcedureWithOperation(operationId = 'operation_1', operationType = 'nestedOperation') {
    const response = await request(app).post('/api/procedures').send({
        name: 'Проверка вложенности',
        raw_canvas_data: {
            nodes: [{ id: operationId, type: operationType, data: { title: 'Вложенная операция' } }],
            edges: []
        }
    });
    assert.equal(response.status, 201);
    return response.body.id;
}

function canvasWithNestedOperation(id) {
    return { nodes: [{ id, type: 'nestedOperation', data: { title: `Операция ${id}` } }], edges: [] };
}

function simpleCanvas() {
    return { nodes: [{ id: 'step', type: 'technologicalStep', data: { title: 'Шаг' } }], edges: [] };
}

async function saveGraph(id, graphId, parentId, operationId, rawCanvasData = simpleCanvas()) {
    return request(app).put(`/api/procedures/${id}/graphs/${encodeURIComponent(graphId)}`).send({
        parent_id: parentId,
        operation_id: operationId,
        title: `Граф ${graphId}`,
        raw_canvas_data: rawCanvasData
    });
}

test('сохраняет дочерний граф с существующей родительской операцией', async () => {
    const id = await createProcedureWithOperation();
    const response = await saveGraph(id, 'operation_1', 'root', 'operation_1');
    assert.equal(response.status, 200);
    const loaded = await request(app).get(`/api/procedures/${id}/graphs/operation_1`).expect(200);
    assert.equal(loaded.body.graph_id, 'operation_1');
});

test('возвращает 404 и не пишет данные для несуществующей процедуры', async () => {
    const response = await saveGraph(99999, 'operation_1', 'root', 'operation_1');
    assert.equal(response.status, 404);
    assert.equal(response.body.code, 'ERR_PROCEDURE_NOT_FOUND');
});

test('отклоняет несуществующий parent_id', async () => {
    const id = await createProcedureWithOperation();
    const response = await saveGraph(id, 'operation_1', 'missing_parent', 'operation_1');
    assert.equal(response.status, 400);
    assert.equal(response.body.code, 'ERR_PARENT_GRAPH_NOT_FOUND');
});

test('отклоняет несуществующий operation_id', async () => {
    const id = await createProcedureWithOperation();
    const response = await saveGraph(id, 'missing_operation', 'root', 'missing_operation');
    assert.equal(response.status, 400);
    assert.equal(response.body.code, 'ERR_INVALID_PARENT_OPERATION');
});

test('отклоняет operation_id, указывающий на STEP', async () => {
    const id = await createProcedureWithOperation('step_1', 'technologicalStep');
    const response = await saveGraph(id, 'step_1', 'root', 'step_1');
    assert.equal(response.status, 400);
    assert.equal(response.body.code, 'ERR_INVALID_PARENT_OPERATION');
});

test('отклоняет несовпадение graphId и operation_id', async () => {
    const id = await createProcedureWithOperation();
    const response = await saveGraph(id, 'different_graph', 'root', 'operation_1');
    assert.equal(response.status, 400);
    assert.equal(response.body.code, 'ERR_INVALID_PARENT_OPERATION');
});

test('разрешает обновление уже существующего корректного графа', async () => {
    const id = await createProcedureWithOperation();
    assert.equal((await saveGraph(id, 'operation_1', 'root', 'operation_1')).status, 200);
    const updated = await saveGraph(id, 'operation_1', 'root', 'operation_1', {
        nodes: [{ id: 'new_step', type: 'technologicalStep', data: { title: 'Обновлённый шаг' } }], edges: []
    });
    assert.equal(updated.status, 200);
    const loaded = await request(app).get(`/api/procedures/${id}/graphs/operation_1`).expect(200);
    assert.equal(loaded.body.raw_canvas_data.nodes[0].id, 'new_step');
});

test('отклоняет циклическую цепочку родителей', async () => {
    const id = await createProcedureWithOperation('graph_a');
    assert.equal((await saveGraph(id, 'graph_a', 'root', 'graph_a', canvasWithNestedOperation('graph_b'))).status, 200);
    assert.equal((await saveGraph(id, 'graph_b', 'graph_a', 'graph_b', canvasWithNestedOperation('graph_a'))).status, 200);
    const response = await saveGraph(id, 'graph_a', 'graph_b', 'graph_a');
    assert.equal(response.status, 400);
    assert.equal(response.body.code, 'ERR_NESTED_GRAPH_CYCLE');
});

test('ограничивает глубину вложенности 32 уровнями', async () => {
    const id = await createProcedureWithOperation('graph_1');
    for (let level = 1; level <= 32; level += 1) {
        const graphId = `graph_${level}`;
        const parentId = level === 1 ? 'root' : `graph_${level - 1}`;
        const operationId = graphId;
        const childCanvas = level < 33 ? canvasWithNestedOperation(`graph_${level + 1}`) : simpleCanvas();
        const response = await saveGraph(id, graphId, parentId, operationId, childCanvas);
        assert.equal(response.status, 200, `уровень ${level}: ${response.text}`);
    }
    const tooDeep = await saveGraph(id, 'graph_33', 'graph_32', 'graph_33');
    assert.equal(tooDeep.status, 400);
    assert.equal(tooDeep.body.code, 'ERR_IMPORT_DEPTH_LIMIT');
});


test('отклоняет перенос родительского графа, если его потомки превысят глубину 32', async () => {
    const rootCanvas = {
        nodes: [
            { id: 'graph_a', type: 'nestedOperation', data: { title: 'Граф A' } },
            { id: 'graph_b', type: 'nestedOperation', data: { title: 'Граф B' } }
        ],
        edges: []
    };
    const created = await request(app).post('/api/procedures').send({ name: 'Проверка глубины потомков', raw_canvas_data: rootCanvas }).expect(201);
    const procedureId = created.body.id;

    assert.equal((await saveGraph(procedureId, 'graph_a', 'root', 'graph_a', canvasWithNestedOperation('graph_a_2'))).status, 200);
    for (let level = 2; level <= 32; level += 1) {
        const graphId = `graph_a_${level}`;
        const parentId = level === 2 ? 'graph_a' : `graph_a_${level - 1}`;
        const childCanvas = level < 32 ? canvasWithNestedOperation(`graph_a_${level + 1}`) : simpleCanvas();
        assert.equal((await saveGraph(procedureId, graphId, parentId, graphId, childCanvas)).status, 200);
    }

    assert.equal((await saveGraph(procedureId, 'graph_b', 'root', 'graph_b', canvasWithNestedOperation('graph_a'))).status, 200);
    const moveTooDeep = await saveGraph(procedureId, 'graph_a', 'graph_b', 'graph_a', canvasWithNestedOperation('graph_a_2'));
    assert.equal(moveTooDeep.status, 400);
    assert.equal(moveTooDeep.body.code, 'ERR_IMPORT_DEPTH_LIMIT');

    const unchanged = await request(app).get(`/api/procedures/${procedureId}/graphs/graph_a`).expect(200);
    assert.equal(unchanged.body.parent_id, 'root');
});
