'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { validateAndConvert } = require('./eplanerConverter');

function makeLinearGraph(prefix, { terminalType = 'technologicalStep' } = {}) {
    const step1 = `${prefix}_step_1`;
    const transition = `${prefix}_transition`;
    const terminal = `${prefix}_${terminalType === 'nestedOperation' ? 'operation' : 'step_2'}`;

    return {
        nodes: [
            {
                id: step1,
                type: 'technologicalStep',
                position: { x: 10, y: 20 },
                data: { title: `${prefix} начало`, actionType: 'START' }
            },
            {
                id: transition,
                type: 'logicalTransition',
                position: { x: 10, y: 100 },
                data: { condition: 'ready == true', timeout: 30 }
            },
            {
                id: terminal,
                type: terminalType,
                position: { x: 10, y: 180 },
                data: terminalType === 'nestedOperation'
                    ? { title: `${prefix} вложенная операция` }
                    : { title: `${prefix} завершение` }
            }
        ],
        edges: [
            { id: `${prefix}_e1`, source: step1, target: transition },
            { id: `${prefix}_e2`, source: transition, target: terminal }
        ]
    };
}

test('экспорт с двумя аргументами сохраняет прежний контракт линейного JSON', () => {
    const graph = makeLinearGraph('root');
    const result = validateAndConvert(graph, 'MainProcedure');

    assert.equal(result.schemaVersion, '2026.1');
    assert.equal(result.procedureCode, 'MainProcedure');
    assert.equal(result.algorithm.type, 'SEQUENTIAL_FLOW');
    assert.deepEqual(
        result.algorithm.steps.map(step => step.type),
        ['STEP', 'TRANSITION', 'STEP']
    );
    assert.equal(result.algorithm.steps[0].nextElementId, 'root_transition');
    assert.equal(result.algorithm.steps[1].rules.maxWaitTimeSeconds, 30);
    assert.equal(result.algorithm.steps[2].nextElementId, null);
    assert.equal('position' in result.algorithm.steps[0], false);
});

test('экспорт встраивает сохранённый вложенный граф и сохраняет referenceSubGraphId', () => {
    const root = makeLinearGraph('root', { terminalType: 'nestedOperation' });
    const child = makeLinearGraph('child');
    const result = validateAndConvert(root, 'MainProcedure', {
        graphId: 'root',
        nestedGraphs: [{
            graph_id: 'root_operation',
            parent_id: 'root',
            operation_id: 'root_operation',
            title: 'Child process',
            raw_canvas_data: child
        }]
    });

    const operation = result.algorithm.steps[2];
    assert.equal(operation.type, 'NESTED_OPERATION');
    assert.equal(operation.referenceSubGraphId, 'root_operation');
    assert.equal(operation.subGraph.id, 'root_operation');
    assert.equal(operation.subGraph.title, 'root вложенная операция');
    assert.deepEqual(
        operation.subGraph.algorithm.steps.map(step => step.type),
        ['STEP', 'TRANSITION', 'STEP']
    );
});

test('экспорт рекурсивно встраивает три уровня вложенных операций', () => {
    const root = makeLinearGraph('root', { terminalType: 'nestedOperation' });
    const child = makeLinearGraph('child', { terminalType: 'nestedOperation' });
    const grandchild = makeLinearGraph('grandchild');

    const result = validateAndConvert(root, 'MainProcedure', {
        graphId: 'root',
        nestedGraphs: [
            {
                graph_id: 'root_operation',
                parent_id: 'root',
                operation_id: 'root_operation',
                title: 'Level 1',
                raw_canvas_data: child
            },
            {
                graph_id: 'child_operation',
                parent_id: 'root_operation',
                operation_id: 'child_operation',
                title: 'Level 2',
                raw_canvas_data: grandchild
            }
        ]
    });

    const level1 = result.algorithm.steps[2].subGraph;
    const level2 = level1.algorithm.steps[2].subGraph;

    assert.equal(level1.id, 'root_operation');
    assert.equal(level2.id, 'child_operation');
    assert.equal(level2.algorithm.steps.length, 3);
    assert.equal(level2.algorithm.steps[0].config.action, 'START');
});

test('полный экспорт отклоняет операцию без сохранённого дочернего графа', () => {
    const root = makeLinearGraph('root', { terminalType: 'nestedOperation' });

    assert.throws(
        () => validateAndConvert(root, 'MainProcedure', {
            graphId: 'root',
            nestedGraphs: []
        }),
        error => {
            assert.equal(error.validationErrors?.[0]?.code, 'ERR_MISSING_SUBGRAPH');
            assert.match(error.message, /не найдена сохранённая дочерняя схема/i);
            return true;
        }
    );
});

test('полный экспорт отклоняет дочерний граф с неверным родителем', () => {
    const root = makeLinearGraph('root', { terminalType: 'nestedOperation' });

    assert.throws(
        () => validateAndConvert(root, 'MainProcedure', {
            graphId: 'root',
            nestedGraphs: [{
                graph_id: 'root_operation',
                parent_id: 'some_other_parent',
                operation_id: 'root_operation',
                title: 'Child process',
                raw_canvas_data: makeLinearGraph('child')
            }]
        }),
        error => {
            assert.equal(error.validationErrors?.[0]?.code, 'ERR_SUBGRAPH_PARENT_MISMATCH');
            return true;
        }
    );
});

test('комментарии и визуальные связи не включаются в экспорт дочерних алгоритмов', () => {
    const graph = makeLinearGraph('root');
    graph.nodes.push({
        id: 'note_1',
        type: 'comment',
        position: { x: 400, y: 20 },
        data: { text: 'UI comment' }
    });
    graph.edges.push({
        id: 'comment_edge_note_1',
        source: 'note_1',
        target: 'root_step_1'
    });

    const result = validateAndConvert(graph, 'MainProcedure');
    assert.equal(result.algorithm.steps.length, 3);
    assert.equal(result.algorithm.steps.some(step => step.id === 'note_1'), false);
});

test('шины AND/OR сохраняются в экспортной последовательности вместе со связями', () => {
    const graph = {
        nodes: [
            { id: 'start', type: 'technologicalStep', data: { title: 'Старт' } },
            { id: 'before_split', type: 'logicalTransition', data: { condition: 'ready' } },
            { id: 'split', type: 'branchBus', data: { mode: 'split', branchCount: 2, branchType: 'AND' } },
            { id: 'left_step', type: 'technologicalStep', data: { title: 'Ветка A' } },
            { id: 'right_step', type: 'technologicalStep', data: { title: 'Ветка B' } },
            { id: 'left_transition', type: 'logicalTransition', data: { condition: 'A_done' } },
            { id: 'right_transition', type: 'logicalTransition', data: { condition: 'B_done' } },
            { id: 'merge', type: 'branchBus', data: { mode: 'merge', branchCount: 2, branchType: 'AND' } },
            { id: 'finish', type: 'technologicalStep', data: { title: 'Финиш' } }
        ],
        edges: [
            { id: 'e1', source: 'start', target: 'before_split' },
            { id: 'e2', source: 'before_split', target: 'split' },
            { id: 'e3', source: 'split', target: 'left_step', sourceHandle: 'out-1' },
            { id: 'e4', source: 'split', target: 'right_step', sourceHandle: 'out-2' },
            { id: 'e5', source: 'left_step', target: 'left_transition' },
            { id: 'e6', source: 'right_step', target: 'right_transition' },
            { id: 'e7', source: 'left_transition', target: 'merge' },
            { id: 'e8', source: 'right_transition', target: 'merge' },
            { id: 'e9', source: 'merge', target: 'finish' }
        ]
    };

    const result = validateAndConvert(graph, 'BranchProcedure');
    const split = result.algorithm.steps.find(step => step.id === 'split');
    const merge = result.algorithm.steps.find(step => step.id === 'merge');

    assert.equal(split.type, 'BRANCH_SPLIT');
    assert.equal(split.branchCount, 2);
    assert.equal(split.branchType, 'AND');
    assert.deepEqual(split.branches, ['left_step', 'right_step']);
    assert.equal(merge.type, 'BRANCH_MERGE');
    assert.equal(merge.branchCount, 2);
    assert.deepEqual(merge.sourceElementIds, ['left_transition', 'right_transition']);
    assert.equal(merge.nextElementId, 'finish');
});
