const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateAndConvert } = require('./eplanerConverterRC1');

const step = (id, data = {}) => ({
    id,
    type: 'technologicalStep',
    data: { title: id, ...data }
});
const transition = (id, data = {}) => ({
    id,
    type: 'logicalTransition',
    data: { condition: `${id}_ready`, ...data }
});
const edge = (source, target, sourceHandle) => ({
    id: `${source}_${target}`,
    source,
    target,
    ...(sourceHandle ? { sourceHandle } : {})
});
const linear = () => ({
    nodes: [step('s1'), transition('t1'), step('s2')],
    edges: [edge('s1', 't1'), edge('t1', 's2')]
});
const parentWithOperation = () => ({
    nodes: [
        step('root_step'),
        transition('root_transition'),
        { id: 'operation', type: 'nestedOperation', data: { title: 'Child', subGraphId: 'child' } }
    ],
    edges: [edge('root_step', 'root_transition'), edge('root_transition', 'operation')]
});

function expectCode(fn, expectedCode) {
    assert.throws(fn, error => {
        assert.ok(Array.isArray(error.validationErrors), error.message);
        assert.ok(
            error.validationErrors.some(item => item.code === expectedCode),
            `Expected ${expectedCode}; got ${error.validationErrors.map(item => item.code).join(', ')}`
        );
        return true;
    });
}

test('rejects missing or malformed root canvas data', () => {
    expectCode(() => validateAndConvert(null, 'Invalid'), 'ERR_INVALID_CANVAS_DATA');
    expectCode(() => validateAndConvert({ nodes: [], edges: null }, 'Invalid'), 'ERR_INVALID_CANVAS_DATA');
});

test('rejects nested graph recursion cycles', () => {
    expectCode(() => validateAndConvert(linear(), 'Cycle', {
        graphId: 'root',
        recursionPath: ['root'],
        nestedGraphs: []
    }), 'ERR_NESTED_GRAPH_CYCLE');
});

test('rejects invalid, duplicate and unsupported node IDs and types', () => {
    expectCode(() => validateAndConvert({ nodes: [{ id: ' ', type: 'technologicalStep', data: {} }], edges: [] }, 'Bad ID'), 'ERR_INVALID_NODE_ID');
    expectCode(() => validateAndConvert({ nodes: [step('dup'), step('dup')], edges: [] }, 'Duplicate'), 'ERR_DUPLICATE_NODE_ID');
    expectCode(() => validateAndConvert({ nodes: [{ id: 'unknown', type: 'mystery', data: {} }], edges: [] }, 'Unknown'), 'ERR_UNKNOWN_NODE_TYPE');
});

test('rejects non-string export identifiers', () => {
    const graph = linear();
    graph.nodes[0].data.exportId = 123;
    expectCode(() => validateAndConvert(graph, 'Invalid Export ID'), 'ERR_INVALID_EXPORT_ID');
});

test('rejects malformed edges and edges that reference missing nodes', () => {
    const graph = linear();
    graph.edges = [null];
    expectCode(() => validateAndConvert(graph, 'Invalid Edge'), 'ERR_INVALID_EDGE');

    const missingTarget = linear();
    missingTarget.edges = [edge('s1', 'missing-node')];
    expectCode(() => validateAndConvert(missingTarget, 'Missing Node'), 'ERR_EDGE_NODE_NOT_FOUND');
});

test('rejects an empty cycle transition condition', () => {
    const graph = {
        nodes: [
            step('entry'),
            transition('entry_transition'),
            step('loop'),
            transition('loop_transition', { condition: '' }),
            { id: 'or_bus', type: 'branchBus', data: { mode: 'split', branchCount: 2, branchType: 'OR' } },
            step('finish')
        ],
        edges: [
            edge('entry', 'entry_transition'),
            edge('entry_transition', 'loop'),
            edge('loop', 'loop_transition'),
            edge('loop_transition', 'or_bus'),
            edge('or_bus', 'loop', 'out-1'),
            edge('or_bus', 'finish', 'out-2')
        ]
    };
    expectCode(() => validateAndConvert(graph, 'Empty Cycle Condition'), 'EMPTY_CONDITION');
});

test('rejects cycles that bypass the OR exit bus while preserving the transition condition', () => {
    const graph = {
        nodes: [
            step('entry'),
            transition('entry_transition'),
            step('loop_step'),
            transition('loop_transition'),
            { id: 'and_bus', type: 'branchBus', data: { mode: 'split', branchCount: 2, branchType: 'AND' } },
            { id: 'or_bus', type: 'branchBus', data: { mode: 'split', branchCount: 2, branchType: 'OR' } },
            step('finish')
        ],
        edges: [
            edge('entry', 'entry_transition'),
            edge('entry_transition', 'loop_step'),
            edge('loop_step', 'and_bus'),
            edge('and_bus', 'or_bus', 'out-1'),
            edge('and_bus', 'loop_transition', 'out-2'),
            edge('loop_transition', 'loop_step'),
            edge('or_bus', 'loop_step', 'out-1'),
            edge('or_bus', 'finish', 'out-2')
        ]
    };
    expectCode(() => validateAndConvert(graph, 'Loop Bypassing Exit Bus'), 'CYCLE');
});

test('rejects a step with multiple outgoing connections', () => {
    const graph = {
        nodes: [step('entry'), transition('t1'), transition('t2'), step('finish1'), step('finish2')],
        edges: [edge('entry', 't1'), edge('entry', 't2'), edge('t1', 'finish1'), edge('t2', 'finish2')]
    };
    expectCode(() => validateAndConvert(graph, 'Multiple Step Outputs'), 'ERR_STEP_MULTIPLE_OUTGOING');
});

test('rejects nested operation metadata bound to a different operation ID', () => {
    expectCode(() => validateAndConvert(parentWithOperation(), 'Parent', {
        graphId: 'root',
        nestedGraphs: [{
            graph_id: 'operation',
            parent_id: 'root',
            operation_id: 'another-operation',
            title: 'Child',
            raw_canvas_data: linear()
        }]
    }), 'ERR_SUBGRAPH_OPERATION_MISMATCH');
});

test('rejects nested canvas data with invalid JSON or missing arrays', () => {
    for (const rawCanvasData of ['{bad json', { nodes: [], edges: null }]) {
        expectCode(() => validateAndConvert(parentWithOperation(), 'Parent', {
            graphId: 'root',
            nestedGraphs: [{
                graph_id: 'operation',
                parent_id: 'root',
                operation_id: 'operation',
                title: 'Child',
                raw_canvas_data: rawCanvasData
            }]
        }), rawCanvasData === '{bad json' ? 'ERR_INVALID_SUBGRAPH_JSON' : 'ERR_INVALID_SUBGRAPH_DATA');
    }
});
