const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const testDbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eplaner-validation-test-'));
const testDbPath = path.join(testDbDir, 'test-validation-response.db');
process.env.DB_PATH = testDbPath;

const { app, db } = require('./server');
const BACKEND_RELEASE = require('./release');

after(() => {
    db.close();
    fs.rmSync(testDbDir, { recursive: true, force: true });
    delete process.env.DB_PATH;
});

test('ответ проверки экспорта содержит структурированный список ошибок без повторов', async () => {
    const created = await request(app)
        .post('/api/procedures')
        .send({
            name: 'Validation response test',
            raw_canvas_data: {
                nodes: [{
                    id: 'isolated-step',
                    type: 'technologicalStep',
                    data: { title: 'Isolated step' }
                }],
                edges: []
            }
        });

    assert.equal(created.status, 201);

    const response = await request(app)
        .post(`/api/procedures/${created.body.id}/export`)
        .send({});

    assert.equal(response.status, 400);
    assert.equal(response.body.error, 'Схема не прошла проверку');
    assert.ok(Array.isArray(response.body.validationErrors));
    assert.ok(response.body.validationErrors.length > 0);

    const keys = response.body.validationErrors.map(item =>
        `${item.code ?? ''}::${item.nodeId ?? ''}::${item.message}`
    );
    assert.equal(new Set(keys).size, keys.length);

    const detailedMessages = response.body.validationErrors
        .map(item => item.message)
        .join('\n');
    assert.equal(response.body.error.includes(detailedMessages), false);
});

test('маршрут проверки состояния возвращает версию Backend из единого источника', async () => {
    const response = await request(app).get('/api/health');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
        status: 'ok',
        service: 'eplaner-backend',
        release: BACKEND_RELEASE
    });
});
