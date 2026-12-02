
const { test } = require('node:test');
const assert = require('node:assert/strict');

const { validateAndConvert } = require('./eplanerConverterRC1');

function createGraph(nodes, edges) {
    return { nodes, edges };
}

function step(id) {
    return {
        id,
        type: 'technologicalStep',
        data: { title: `��� ${id}` }
    };
}

function transition(id) {
    return {
        id,
        type: 'logicalTransition',
        data: { condition: 'true' }
    };
}

function edge(source, target) {
    return { id: `${source}_${target}`, source, target };
}

// 1. �������� ����������� ��������.
test('������������ ���������� ������������������', () => {
    const graph = createGraph(
        [step('s1'), transition('t1'), step('s2')],
        [edge('s1', 't1'), edge('t1', 's2')]
    );

    const result = validateAndConvert(graph, 'Test');

    assert.equal(result.algorithm.steps.length, 3);
    assert.equal(result.algorithm.steps[0].type, 'STEP');
    assert.equal(result.algorithm.steps[1].type, 'TRANSITION');
    assert.equal(result.algorithm.steps[2].type, 'STEP');
});

// 2. ������������� ����.
test('��������� ������������� ����', () => {
    const graph = createGraph([step('s1')], []);

    assert.throws(
        () => validateAndConvert(graph, 'Test'),
        error => error.validationErrors.some(
            item => item.code === 'DISCONNECTED_NODE'
        )
    );
});

// 3. ������� ��� ������.
test('��������� ������� ��� ��������� �����', () => {
    const graph = createGraph(
        [step('s1'), transition('t1')],
        [edge('s1', 't1')]
    );

    assert.throws(
        () => validateAndConvert(graph, 'Test'),
        error => error.validationErrors.some(
            item => item.code === 'TRANSITION_WITHOUT_OUTPUT'
        )
    );
});

// 4. ������� ��� �����.
test('��������� ������� ��� �������� �����', () => {
    const graph = createGraph(
        [transition('t1'), step('s1')],
        [edge('t1', 's1')]
    );

    assert.throws(
        () => validateAndConvert(graph, 'Test'),
        error => error.validationErrors.some(
            item => item.code === 'TRANSITION_WITHOUT_INPUT'
        )
    );
});

// 5. ����������� �����.
test('������������ ����', () => {
    const graph = createGraph(
        [step('s1'), transition('t1'), step('s2'), transition('t2')],
        [
            edge('s1', 't1'),
            edge('t1', 's2'),
            edge('s2', 't2'),
            edge('t2', 's1')
        ]
    );

    assert.throws(
        () => validateAndConvert(graph, 'Test'),
        error => error.validationErrors.some(
            item => item.code === 'CYCLE'
        )
    );
});
test('��������� STEP ? STEP', () => {
    const graph = createGraph(
        [step('s1'), step('s2')],
        [edge('s1', 's2')]
    );

    assert.throws(
        () => validateAndConvert(graph, 'Test'),
        error => error.validationErrors.some(
            item => item.code === 'STEP_TO_STEP'
        )
    );
});

test('��������� TRANSITION ? TRANSITION', () => {
    const graph = createGraph(
        [step('s1'), transition('t1'), transition('t2'), step('s2')],
        [
            edge('s1', 't1'),
            edge('t1', 't2'),
            edge('t2', 's2')
        ]
    );

    assert.throws(
        () => validateAndConvert(graph, 'Test'),
        error => error.validationErrors.some(
            item => item.code === 'TRANSITION_TO_TRANSITION'
        )
    );
});

test('��������� ��� ��� ��������', () => {
    const graph = createGraph(
        [{ ...step('s1'), data: { title: '' } }],
        []
    );

    assert.throws(
        () => validateAndConvert(graph, 'Test'),
        error => error.validationErrors.some(
            item => item.code === 'EMPTY_STEP_NAME'
        )
    );
});

test('��������� ������� ��� �������', () => {
    const graph = createGraph(
        [
            step('s1'),
            { ...transition('t1'), data: { condition: '' } },
            step('s2')
        ],
        [edge('s1', 't1'), edge('t1', 's2')]
    );

    assert.throws(
        () => validateAndConvert(graph, 'Test'),
        error => error.validationErrors.some(
            item => item.code === 'EMPTY_CONDITION'
        )
    );
});