const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const fs = require('node:fs');
const path = require('node:path');
const release = require('./rc1/release');

const testDbPath = path.join(__dirname, 'test-validation-response.db');
process.env.DB_PATH = testDbPath;

const { app, db } = require('./rc1/server');

after(() => {
    db.close();
    if (fs.existsSync(testDbPath)) fs.unlinkSync(testDbPath);
    delete process.env.DB_PATH;
});

test('export validation response contains one structured copy, not duplicated text', async () => {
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

test('health endpoint reports the packaged backend release', async () => {
    const response = await request(app).get('/api/health');
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, {
        status: 'ok',
        service: 'eplaner-backend',
        release
    });
});
