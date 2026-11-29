
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('fs');
const path = require('path');

const testDbPath = path.join(__dirname, 'test-eplaner.db');

process.env.DB_PATH = testDbPath;

const { app, db } = require('./server');

const canvas = {
    nodes: [
        {
            id: 'step1',
            type: 'technologicalStep',
            data: { title: 'Шаг 1' }
        }
    ],
    edges: []
};

let procedureId;

after(() => {
    db.close();

    if (fs.existsSync(testDbPath)) {
        fs.unlinkSync(testDbPath);
    }

    delete process.env.DB_PATH;
});

test('POST: создание схемы', async () => {
    const response = await request(app)
        .post('/api/procedures')
        .send({
            name: 'API Test',
            raw_canvas_data: canvas
        });

    assert.equal(response.status, 201);
    assert.equal(response.body.name, 'API Test');

    procedureId = response.body.id;
});

test('GET: получение списка схем', async () => {
    const response = await request(app)
        .get('/api/procedures');

    assert.equal(response.status, 200);
    assert.ok(response.body.some(item => item.id === procedureId));
});

test('GET: получение схемы по ID', async () => {
    const response = await request(app)
        .get(`/api/procedures/${procedureId}`);

    assert.equal(response.status, 200);
    assert.equal(response.body.name, 'API Test');
    assert.deepEqual(response.body.raw_canvas_data, canvas);
});

test('PUT: обновление схемы', async () => {
    const updatedCanvas = {
        nodes: [
            {
                id: 'step2',
                type: 'technologicalStep',
                data: { title: 'Обновлённый шаг' }
            }
        ],
        edges: []
    };

    const response = await request(app)
        .put(`/api/procedures/${procedureId}`)
        .send({
            name: 'Updated API Test',
            raw_canvas_data: updatedCanvas
        });

    assert.equal(response.status, 200);

    const saved = await request(app)
        .get(`/api/procedures/${procedureId}`);

    assert.equal(saved.body.name, 'Updated API Test');
    assert.deepEqual(saved.body.raw_canvas_data, updatedCanvas);
});

test('PATCH: изменение названия', async () => {
    const response = await request(app)
        .patch(`/api/procedures/${procedureId}`)
        .send({ name: 'Renamed API Test' });

    assert.equal(response.status, 200);
    assert.equal(response.body.name, 'Renamed API Test');
});

test('PUT: сохранение вложенной схемы', async () => {
    const response = await request(app)
        .put(`/api/procedures/${procedureId}/graphs/graph1`)
        .send({
            parent_id: 'root',
            operation_id: 'operation1',
            title: 'Вложенная операция',
            raw_canvas_data: canvas
        });

    assert.equal(response.status, 200);
});

test('GET: загрузка вложенной схемы', async () => {
    const response = await request(app)
        .get(`/api/procedures/${procedureId}/graphs/graph1`);

    assert.equal(response.status, 200);
    assert.equal(response.body.title, 'Вложенная операция');
    assert.deepEqual(response.body.raw_canvas_data, canvas);
});

test('DELETE: каскадное удаление схемы и вложенных схем', async () => {
    const response = await request(app)
        .delete(`/api/procedures/${procedureId}`);

    assert.equal(response.status, 200);

    const nestedCount = db.prepare(
        'SELECT COUNT(*) AS count FROM nested_graphs WHERE procedure_id = ?'
    ).get(procedureId).count;

    assert.equal(nestedCount, 0);
});

test('GET: удалённая схема возвращает 404', async () => {
    const response = await request(app)
        .get(`/api/procedures/${procedureId}`);

    assert.equal(response.status, 404);
});
