'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eplaner-export-test-'));
const testDbPath = path.join(testDbDir, 'export.db');
process.env.DB_PATH = testDbPath;

const { app, db } = require('./server');

after(() => {
    db.close();
    fs.rmSync(testDbDir, { recursive: true, force: true });
    delete process.env.DB_PATH;
});


function makeLinearCanvas(prefix) {
    return {
        nodes: [
            { id: `${prefix}_step_1`, type: 'technologicalStep', data: { title: `${prefix} — шаг 1` } },
            { id: `${prefix}_transition`, type: 'logicalTransition', data: { condition: 'ready == true' } },
            { id: `${prefix}_step_2`, type: 'technologicalStep', data: { title: `${prefix} — шаг 2` } }
        ],
        edges: [
            { id: `${prefix}_e1`, source: `${prefix}_step_1`, target: `${prefix}_transition` },
            { id: `${prefix}_e2`, source: `${prefix}_transition`, target: `${prefix}_step_2` }
        ]
    };
}

function makeRootWithOperation(title = 'Актуальная операция') {
    return {
        nodes: [
            { id: 'root_step', type: 'technologicalStep', data: { title: 'Старт' } },
            { id: 'root_transition', type: 'logicalTransition', data: { condition: 'ready == true' } },
            { id: 'operation_1', type: 'nestedOperation', data: { title } }
        ],
        edges: [
            { id: 'root_e1', source: 'root_step', target: 'root_transition' },
            { id: 'root_e2', source: 'root_transition', target: 'operation_1' }
        ]
    };
}

async function createProcedure(name, canvas) {
    const response = await request(app).post('/api/procedures').send({ name, raw_canvas_data: canvas });
    assert.equal(response.status, 201);
    return response.body.id;
}

function nestedGraph(rawCanvasData, title = 'Вложенная операция', graphId = 'operation_1', parentId = 'root') {
    return {
        graph_id: graphId,
        parent_id: parentId,
        operation_id: graphId,
        title,
        raw_canvas_data: rawCanvasData
    };
}

function canvasWithNestedOperation(graphId) {
    return {
        nodes: [
            { id: 'child_step', type: 'technologicalStep', data: { title: 'Шаг перед операцией' } },
            { id: 'child_transition', type: 'logicalTransition', data: { condition: 'ready == true' } },
            { id: graphId, type: 'nestedOperation', data: { title: `Операция ${graphId}` } }
        ],
        edges: [
            { id: 'child_e1', source: 'child_step', target: 'child_transition' },
            { id: 'child_e2', source: 'child_transition', target: graphId }
        ]
    };
}

test('экспортирует согласованный snapshot корневого и вложенного графов из тела запроса', async () => {
    const id = await createProcedure('Экспорт snapshot', makeRootWithOperation('Старая операция'));
    const oldChild = makeLinearCanvas('old');
    await request(app).put(`/api/procedures/${id}/graphs/operation_1`).send({
        parent_id: 'root', operation_id: 'operation_1', title: 'Старая версия', raw_canvas_data: oldChild
    }).expect(200);

    const newRoot = makeRootWithOperation('Новая операция');
    const newChild = makeLinearCanvas('new');
    const response = await request(app).post(`/api/procedures/${id}/export`).send({
        raw_canvas_data: newRoot,
        nested_graphs: [nestedGraph(newChild, 'Новая версия')]
    }).expect(200);

    const nestedStep = response.body.algorithm.steps.find(step => step.type === 'NESTED_OPERATION');
    assert.equal(nestedStep.name, 'Новая операция');
    assert.equal(nestedStep.subGraph.title, 'Новая операция');
    assert.equal(nestedStep.subGraph.algorithm.steps[0].name, 'new — шаг 1');

    const savedRoot = await request(app).get(`/api/procedures/${id}`).expect(200);
    const savedChild = await request(app).get(`/api/procedures/${id}/graphs/operation_1`).expect(200);
    assert.equal(savedRoot.body.raw_canvas_data.nodes.find(node => node.id === 'operation_1').data.title, 'Новая операция');
    assert.equal(savedChild.body.title, 'Новая версия');
    assert.equal(savedChild.body.raw_canvas_data.nodes[0].data.title, 'new — шаг 1');
});

test('отклоняет частичный snapshot вместо смешивания данных запроса и SQLite', async () => {
    const id = await createProcedure('Частичный snapshot', makeRootWithOperation());
    const child = makeLinearCanvas('stored');
    await request(app).put(`/api/procedures/${id}/graphs/operation_1`).send({
        parent_id: 'root', operation_id: 'operation_1', title: 'Сохранённая версия', raw_canvas_data: child
    }).expect(200);

    const updatedRoot = makeRootWithOperation('Несохранённый root');
    const response = await request(app).post(`/api/procedures/${id}/export`).send({ raw_canvas_data: updatedRoot }).expect(400);
    assert.equal(response.body.code, 'ERR_INVALID_EXPORT_SNAPSHOT');

    const savedRoot = await request(app).get(`/api/procedures/${id}`).expect(200);
    assert.equal(savedRoot.body.raw_canvas_data.nodes.find(node => node.id === 'operation_1').data.title, 'Актуальная операция');
});

test('отклоняет snapshot с отсутствующим дочерним графом', async () => {
    const id = await createProcedure('Нет дочернего графа', makeRootWithOperation());
    const response = await request(app).post(`/api/procedures/${id}/export`).send({
        raw_canvas_data: makeRootWithOperation(), nested_graphs: []
    }).expect(400);
    assert.equal(response.body.code, 'ERR_MISSING_SUBGRAPH');
});

test('отклоняет лишний вложенный граф, не связанный с операцией родителя', async () => {
    const id = await createProcedure('Лишний граф', makeRootWithOperation());
    const response = await request(app).post(`/api/procedures/${id}/export`).send({
        raw_canvas_data: makeRootWithOperation(),
        nested_graphs: [{ ...nestedGraph(makeLinearCanvas('child')), graph_id: 'other', operation_id: 'other' }]
    }).expect(400);
    assert.equal(response.body.code, 'ERR_INVALID_PARENT_OPERATION');
});

test('сценарий без snapshot целиком использует root и nested graphs из SQLite', async () => {
    const id = await createProcedure('Экспорт из БД', makeRootWithOperation());
    await request(app).put(`/api/procedures/${id}/graphs/operation_1`).send({
        parent_id: 'root', operation_id: 'operation_1', title: 'Из БД', raw_canvas_data: makeLinearCanvas('database')
    }).expect(200);

    const response = await request(app).post(`/api/procedures/${id}/export`).send({}).expect(200);
    const nestedStep = response.body.algorithm.steps.find(step => step.type === 'NESTED_OPERATION');
    assert.equal(nestedStep.subGraph.algorithm.steps[0].name, 'database — шаг 1');
});


test('экспортирует корневой граф без вложенных операций с пустым snapshot', async () => {
    const id = await createProcedure('Экспорт без вложенности', makeLinearCanvas('root_only'));
    const response = await request(app).post(`/api/procedures/${id}/export`).send({
        raw_canvas_data: makeLinearCanvas('root_snapshot'),
        nested_graphs: []
    }).expect(200);

    assert.equal(response.body.algorithm.steps.length, 3);
    const saved = await request(app).get(`/api/procedures/${id}`).expect(200);
    assert.equal(saved.body.raw_canvas_data.nodes[0].id, 'root_snapshot_step_1');
});

test('экспортирует несколько уровней вложенности из одного snapshot', async () => {
    const id = await createProcedure('Многоуровневый экспорт', makeRootWithOperation());
    const childCanvas = canvasWithNestedOperation('operation_2');
    const grandchildCanvas = makeLinearCanvas('grandchild');
    const response = await request(app).post(`/api/procedures/${id}/export`).send({
        raw_canvas_data: makeRootWithOperation(),
        nested_graphs: [
            nestedGraph(childCanvas, 'Первая вложенная операция', 'operation_1', 'root'),
            nestedGraph(grandchildCanvas, 'Вторая вложенная операция', 'operation_2', 'operation_1')
        ]
    }).expect(200);

    const rootOperation = response.body.algorithm.steps.find(step => step.type === 'NESTED_OPERATION');
    const childOperation = rootOperation.subGraph.algorithm.steps.find(step => step.type === 'NESTED_OPERATION');
    assert.equal(rootOperation.subGraph.id, 'operation_1');
    assert.equal(childOperation.subGraph.id, 'operation_2');
    assert.equal(childOperation.subGraph.algorithm.steps[0].name, 'grandchild — шаг 1');
});
