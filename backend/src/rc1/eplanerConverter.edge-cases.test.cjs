const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateAndConvert } = require('./eplanerConverter');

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

test('отклоняет отсутствующие или некорректные данные корневого холста', () => {
    expectCode(() => validateAndConvert(null, 'Invalid'), 'ERR_INVALID_CANVAS_DATA');
    expectCode(() => validateAndConvert({ nodes: [], edges: null }, 'Invalid'), 'ERR_INVALID_CANVAS_DATA');
});

test('отклоняет циклические ссылки во вложенных графах', () => {
    expectCode(() => validateAndConvert(linear(), 'Cycle', {
        graphId: 'root',
        recursionPath: ['root'],
        nestedGraphs: []
    }), 'ERR_NESTED_GRAPH_CYCLE');
});

test('отклоняет некорректные, повторяющиеся ID и неподдерживаемые типы узлов', () => {
    expectCode(() => validateAndConvert({ nodes: [{ id: ' ', type: 'technologicalStep', data: {} }], edges: [] }, 'Bad ID'), 'ERR_INVALID_NODE_ID');
    expectCode(() => validateAndConvert({ nodes: [step('dup'), step('dup')], edges: [] }, 'Duplicate'), 'ERR_DUPLICATE_NODE_ID');
    expectCode(() => validateAndConvert({ nodes: [{ id: 'unknown', type: 'mystery', data: {} }], edges: [] }, 'Unknown'), 'ERR_UNKNOWN_NODE_TYPE');
});

test('отклоняет внешние ID экспорта, которые не являются строками', () => {
    const graph = linear();
    graph.nodes[0].data.exportId = 123;
    expectCode(() => validateAndConvert(graph, 'Invalid Export ID'), 'ERR_INVALID_EXPORT_ID');
});

test('отклоняет некорректные связи и ссылки на отсутствующие узлы', () => {
    const graph = linear();
    graph.edges = [null];
    expectCode(() => validateAndConvert(graph, 'Invalid Edge'), 'ERR_INVALID_EDGE');

    const missingTarget = linear();
    missingTarget.edges = [edge('s1', 'missing-node')];
    expectCode(() => validateAndConvert(missingTarget, 'Missing Node'), 'ERR_EDGE_NODE_NOT_FOUND');
});

test('отклоняет цикл с пустым условием перехода', () => {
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

test('отклоняет циклы, обходящие выходную OR-шину', () => {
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

test('отклоняет шаг с несколькими исходящими связями', () => {
    const graph = {
        nodes: [step('entry'), transition('t1'), transition('t2'), step('finish1'), step('finish2')],
        edges: [edge('entry', 't1'), edge('entry', 't2'), edge('t1', 'finish1'), edge('t2', 'finish2')]
    };
    expectCode(() => validateAndConvert(graph, 'Multiple Step Outputs'), 'ERR_STEP_MULTIPLE_OUTGOING');
});

test('отклоняет метаданные вложенной операции с другим ID операции', () => {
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

test('отклоняет вложенные данные холста с некорректным JSON или отсутствующими массивами', () => {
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


test('ограничивает количество ветвей шины диапазоном от 2 до 8', () => {
    const splitNodes = [
        step('split_start'),
        transition('split_transition'),
        { id: 'split_bus', type: 'branchBus', data: { mode: 'split', branchType: 'AND' } },
        ...Array.from({ length: 9 }, (_, index) => step(`split_end_${index + 1}`))
    ];
    const splitEdges = [
        edge('split_start', 'split_transition'),
        edge('split_transition', 'split_bus'),
        ...Array.from({ length: 9 }, (_, index) => edge('split_bus', `split_end_${index + 1}`, `out-${index + 1}`))
    ];
    expectCode(() => validateAndConvert({ nodes: splitNodes, edges: splitEdges }, 'Девять ветвей split'), 'ERR_INVALID_BRANCH_SPLIT');

    const mergeNodes = [
        ...Array.from({ length: 9 }, (_, index) => step(`merge_start_${index + 1}`)),
        { id: 'merge_bus', type: 'branchBus', data: { mode: 'merge', branchType: 'AND' } },
        step('merge_finish')
    ];
    const mergeEdges = [
        ...Array.from({ length: 9 }, (_, index) => edge(`merge_start_${index + 1}`, 'merge_bus', `out-${index + 1}`)),
        edge('merge_bus', 'merge_finish')
    ];
    expectCode(() => validateAndConvert({ nodes: mergeNodes, edges: mergeEdges }, 'Девять ветвей merge'), 'ERR_INVALID_BRANCH_MERGE');
});
