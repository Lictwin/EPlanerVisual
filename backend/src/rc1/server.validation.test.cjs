'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eplaner-api-validation-test-'));
const testDbPath = path.join(testDbDir, 'validation.db');
process.env.DB_PATH = testDbPath;

const { app, db } = require('./server');

after(() => {
    db.close();
    fs.rmSync(testDbDir, { recursive: true, force: true });
    delete process.env.DB_PATH;
});


test('POST отклоняет пустое название процедуры и название из пробелов', async () => {
    for (const name of ['', '   ', null]) {
        const response = await request(app).post('/api/procedures').send({ name, raw_canvas_data: { nodes: [], edges: [] } });
        assert.equal(response.status, 400);
    }
});

test('POST отклоняет отсутствующие или некорректные массивы холста', async () => {
    const cases = [
        { name: 'missing canvas' },
        { name: 'missing nodes', raw_canvas_data: { edges: [] } },
        { name: 'missing edges', raw_canvas_data: { nodes: [] } },
        { name: 'nodes not array', raw_canvas_data: { nodes: {}, edges: [] } },
        { name: 'edges not array', raw_canvas_data: { nodes: [], edges: {} } }
    ];
    for (const item of cases) {
        const response = await request(app).post('/api/procedures').send(item);
        assert.equal(response.status, 400, item.name);
    }
});

test('GET возвращает 404 для отсутствующей процедуры', async () => {
    const response = await request(app).get('/api/procedures/987654321');
    assert.equal(response.status, 404);
});

test('PUT возвращает 404 и не создаёт отсутствующую процедуру', async () => {
    const response = await request(app).put('/api/procedures/987654321').send({
        name: 'Не создавать', raw_canvas_data: { nodes: [], edges: [] }
    });
    assert.equal(response.status, 404);
});

test('PUT отклоняет некорректный холст и пустое название', async () => {
    const created = await request(app).post('/api/procedures').send({
        name: 'Исходная', raw_canvas_data: { nodes: [], edges: [] }
    }).expect(201);
    const badCanvas = await request(app).put(`/api/procedures/${created.body.id}`).send({
        name: 'Новое имя', raw_canvas_data: { nodes: [], edges: null }
    });
    assert.equal(badCanvas.status, 400);
    const badName = await request(app).put(`/api/procedures/${created.body.id}`).send({
        name: '   ', raw_canvas_data: { nodes: [], edges: [] }
    });
    assert.equal(badName.status, 400);
    const loaded = await request(app).get(`/api/procedures/${created.body.id}`).expect(200);
    assert.equal(loaded.body.name, 'Исходная');
});

test('PATCH отклоняет отсутствующее и пустое название, не изменяя запись', async () => {
    const created = await request(app).post('/api/procedures').send({
        name: 'Стабильное имя', raw_canvas_data: { nodes: [], edges: [] }
    }).expect(201);
    for (const body of [{}, { name: '' }, { name: '   ' }]) {
        const response = await request(app).patch(`/api/procedures/${created.body.id}`).send(body);
        assert.equal(response.status, 400);
    }
    const loaded = await request(app).get(`/api/procedures/${created.body.id}`).expect(200);
    assert.equal(loaded.body.name, 'Стабильное имя');
});

test('PATCH возвращает 404 для отсутствующей процедуры', async () => {
    const response = await request(app).patch('/api/procedures/987654321').send({ name: 'Новое имя' });
    assert.equal(response.status, 404);
});
