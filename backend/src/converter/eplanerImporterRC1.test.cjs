'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { importEplanerDocument, layoutCanvasTopDown } = require('./eplanerImporterRC1');
const { validateAndConvert } = require('./eplanerConverterRC1');

function makeLinearAlgorithm(prefix = 'main') {
    return {
        type: 'SEQUENTIAL_FLOW',
        steps: [
            {
                id: `${prefix}_step_1`,
                sequenceOrder: 1,
                name: 'Подача сырья',
                type: 'STEP',
                config: { action: 'FEED', variables: ['tank.level', 'pump.status'] },
                nextElementId: `${prefix}_transition`
            },
            {
                id: `${prefix}_transition`,
                sequenceOrder: 2,
                type: 'TRANSITION',
                rules: { expression: 'tank.level > 10', maxWaitTimeSeconds: 45 },
                nextElementId: `${prefix}_step_2`
            },
            {
                id: `${prefix}_step_2`,
                sequenceOrder: 3,
                name: 'Нагрев',
                type: 'STEP',
                config: { action: 'HEAT' },
                nextElementId: null
            }
        ]
    };
}

test('imports a linear EPlaner JSON export and restores node data and links', () => {
    const imported = importEplanerDocument({
        schemaVersion: '2026.1',
        procedureCode: 'MilkPasteurization',
        algorithm: makeLinearAlgorithm()
    });

    assert.equal(imported.name, 'MilkPasteurization');
    assert.equal(imported.rootCanvasData.nodes.length, 3);
    assert.equal(imported.rootCanvasData.edges.length, 2);
    assert.equal(imported.rootCanvasData.nodes[0].data.title, 'Подача сырья');
    assert.equal(imported.rootCanvasData.nodes[0].data.actionType, 'FEED');
    assert.deepEqual(imported.rootCanvasData.nodes[0].data.variables, ['tank.level', 'pump.status']);
    assert.equal(imported.rootCanvasData.nodes[1].data.condition, 'tank.level > 10');
    assert.equal(imported.rootCanvasData.nodes[1].data.timeout, 45);
    assert.deepEqual(imported.nestedGraphs, []);
});

test('imports AND split and merge buses with exact React Flow handle assignments', () => {
    const imported = importEplanerDocument({
        procedureCode: 'ParallelProcess',
        algorithm: {
            type: 'SEQUENTIAL_FLOW',
            steps: [
                { id: 'start', type: 'STEP', sequenceOrder: 1, name: 'Старт', nextElementId: 'split' },
                { id: 'split', type: 'BRANCH_SPLIT', mode: 'split', branchType: 'AND', branches: ['left', 'right'], branchCount: 2, nextElementId: null },
                { id: 'left', type: 'TRANSITION', sequenceOrder: 3, rules: { expression: 'left_ready' }, nextElementId: 'merge' },
                { id: 'right', type: 'TRANSITION', sequenceOrder: 4, rules: { expression: 'right_ready' }, nextElementId: 'merge' },
                { id: 'merge', type: 'BRANCH_MERGE', mode: 'merge', branchType: 'AND', sourceElementIds: ['left', 'right'], branchCount: 2, nextElementId: 'finish' },
                { id: 'finish', type: 'STEP', sequenceOrder: 6, name: 'Финиш', nextElementId: null }
            ]
        }
    });

    const nodes = imported.rootCanvasData.nodes;
    const edges = imported.rootCanvasData.edges;
    const split = nodes.find(node => node.id === 'split');
    const merge = nodes.find(node => node.id === 'merge');

    assert.equal(split.type, 'branchBus');
    assert.equal(split.data.mode, 'split');
    assert.equal(split.data.branchType, 'AND');
    assert.equal(split.data.branchCount, 2);
    assert.equal(merge.type, 'branchBus');
    assert.equal(merge.data.mode, 'merge');
    assert.equal(edges.length, 6);
    assert.ok(edges.some(edge => edge.source === 'split' && edge.target === 'left' && edge.sourceHandle === 'out-1'));
    assert.ok(edges.some(edge => edge.source === 'split' && edge.target === 'right' && edge.sourceHandle === 'out-2'));
    assert.ok(edges.some(edge => edge.source === 'left' && edge.target === 'merge' && edge.targetHandle === 'in-1'));
    assert.ok(edges.some(edge => edge.source === 'right' && edge.target === 'merge' && edge.targetHandle === 'in-2'));
    assert.equal(new Set(edges.map(edge => `${edge.source}::${edge.target}`)).size, edges.length);
});

test('imports nested operations recursively and assigns graph IDs compatible with editor navigation', () => {
    const childAlgorithm = makeLinearAlgorithm('child');
    const document = {
        procedureCode: 'NestedProcedure',
        algorithm: {
            type: 'SEQUENTIAL_FLOW',
            steps: [
                { id: 'root_start', type: 'STEP', sequenceOrder: 1, name: 'Старт', nextElementId: 'operation_1' },
                {
                    id: 'operation_1',
                    type: 'NESTED_OPERATION',
                    sequenceOrder: 2,
                    name: 'Пастеризация',
                    referenceSubGraphId: 'operation_1',
                    subGraph: { id: 'operation_1', title: 'Пастеризация', algorithm: childAlgorithm },
                    nextElementId: null
                }
            ]
        }
    };

    const imported = importEplanerDocument(document);
    assert.equal(imported.nestedGraphs.length, 1);
    assert.equal(imported.nestedGraphs[0].graph_id, 'operation_1');
    assert.equal(imported.nestedGraphs[0].parent_id, 'root');
    assert.equal(imported.nestedGraphs[0].operation_id, 'operation_1');
    assert.equal(imported.nestedGraphs[0].raw_canvas_data.nodes.length, 3);
    assert.equal(imported.nestedGraphs[0].raw_canvas_data.edges.length, 2);
});

test('rejects nested operations when the exported file omits the child graph payload', () => {
    assert.throws(
        () => importEplanerDocument({
            procedureCode: 'MissingChild',
            algorithm: {
                type: 'SEQUENTIAL_FLOW',
                steps: [{ id: 'operation', type: 'NESTED_OPERATION', name: 'Пустая операция', referenceSubGraphId: 'child' }]
            }
        }),
        error => error.code === 'ERR_MISSING_SUBGRAPH_PAYLOAD'
    );
});

test('rejects references to missing exported elements', () => {
    assert.throws(
        () => importEplanerDocument({
            procedureCode: 'BrokenLinks',
            algorithm: {
                type: 'SEQUENTIAL_FLOW',
                steps: [{ id: 'step', type: 'STEP', name: 'Шаг', nextElementId: 'missing' }]
            }
        }),
        error => error.code === 'ERR_REFERENCE_NOT_FOUND'
    );
});

test('imports raw React Flow JSON for a simple canvas', () => {
    const imported = importEplanerDocument({
        name: 'RawCanvas',
        nodes: [{ id: 'step', type: 'technologicalStep', position: { x: 10, y: 20 }, data: { title: 'Шаг' } }],
        edges: []
    });

    assert.equal(imported.name, 'RawCanvas');
    assert.equal(imported.rootCanvasData.nodes[0].position.x, 10);
    assert.equal(imported.rootCanvasData.nodes[0].data.title, 'Шаг');
});

test('rejects invalid JSON strings and unsupported node types', () => {
    assert.throws(() => importEplanerDocument('{bad json'), error => error.code === 'ERR_INVALID_JSON');
    assert.throws(
        () => importEplanerDocument({ nodes: [{ id: 'n1', type: 'unknown' }], edges: [] }),
        error => error.code === 'ERR_UNKNOWN_NODE_TYPE'
    );
});


test('imports a document produced by the project exporter without losing a saved nested graph', () => {
    const root = {
        nodes: [
            { id: 'root_step', type: 'technologicalStep', data: { title: 'Старт', actionType: 'START' } },
            { id: 'root_transition', type: 'logicalTransition', data: { condition: 'ready == true' } },
            { id: 'operation_1', type: 'nestedOperation', data: { title: 'Пастеризация' } }
        ],
        edges: [
            { id: 'root_e1', source: 'root_step', target: 'root_transition' },
            { id: 'root_e2', source: 'root_transition', target: 'operation_1' }
        ]
    };
    const child = {
        nodes: [
            { id: 'child_step_1', type: 'technologicalStep', data: { title: 'Нагрев' } },
            { id: 'child_transition', type: 'logicalTransition', data: { condition: 'temperature >= 80' } },
            { id: 'child_step_2', type: 'technologicalStep', data: { title: 'Выдержка' } }
        ],
        edges: [
            { id: 'child_e1', source: 'child_step_1', target: 'child_transition' },
            { id: 'child_e2', source: 'child_transition', target: 'child_step_2' }
        ]
    };

    const exported = validateAndConvert(root, 'RoundTripProcedure', {
        graphId: 'root',
        nestedGraphs: [{
            graph_id: 'operation_1',
            parent_id: 'root',
            operation_id: 'operation_1',
            title: 'Пастеризация',
            raw_canvas_data: child
        }]
    });
    const imported = importEplanerDocument(exported);

    assert.equal(imported.name, 'RoundTripProcedure');
    assert.equal(imported.rootCanvasData.nodes.length, 3);
    assert.equal(imported.rootCanvasData.edges.length, 2);
    assert.equal(imported.nestedGraphs.length, 1);
    assert.equal(imported.nestedGraphs[0].graph_id, 'operation_1');
    assert.equal(imported.nestedGraphs[0].raw_canvas_data.nodes.length, 3);
    assert.equal(imported.nestedGraphs[0].raw_canvas_data.edges.length, 2);
});


test('keeps nested graph API IDs separate from custom exported operation IDs', () => {
    const imported = importEplanerDocument({
        procedureCode: 'CustomOperationId',
        algorithm: {
            type: 'SEQUENTIAL_FLOW',
            steps: [
                { id: 'start', type: 'STEP', name: 'Старт', nextElementId: 'operation-export-id' },
                {
                    id: 'operation-export-id',
                    type: 'NESTED_OPERATION',
                    name: 'Операция',
                    referenceSubGraphId: 'operation-internal-id',
                    subGraph: {
                        id: 'operation-internal-id',
                        title: 'Операция',
                        algorithm: { type: 'SEQUENTIAL_FLOW', steps: [] }
                    },
                    nextElementId: null
                }
            ]
        }
    });

    const operationNode = imported.rootCanvasData.nodes.find(node => node.type === 'nestedOperation');
    assert.equal(operationNode.id, 'operation-internal-id');
    assert.equal(operationNode.data.exportId, 'operation-export-id');
    assert.equal(imported.rootCanvasData.edges[0].target, 'operation-internal-id');
    assert.equal(imported.nestedGraphs[0].graph_id, 'operation-internal-id');
});

test('rejects semantically invalid EPlaner algorithms before they can be saved', () => {
    assert.throws(
        () => importEplanerDocument({
            procedureCode: 'DisconnectedProcess',
            algorithm: {
                type: 'SEQUENTIAL_FLOW',
                steps: [
                    { id: 'step_1', type: 'STEP', name: 'Одинокий шаг', nextElementId: null }
                ]
            }
        }),
        error => error.code === 'ERR_INVALID_GRAPH' && /не подключён/.test(error.message)
    );
});

test('imports raw canvas payloads stored as JSON strings and removes transient UI selection state', () => {
    const imported = importEplanerDocument({
        name: 'RawCanvasString',
        raw_canvas_data: JSON.stringify({
            nodes: [{
                id: 'raw-step',
                type: 'technologicalStep',
                position: { x: 40, y: 60 },
                selected: true,
                dragging: true,
                data: { title: 'Восстановленный шаг' }
            }],
            edges: []
        })
    });

    const node = imported.rootCanvasData.nodes[0];
    assert.equal(node.position.x, 40);
    assert.equal(node.selected, undefined);
    assert.equal(node.dragging, undefined);
    assert.equal(node.data.title, 'Восстановленный шаг');
});

test('round-trips an OR split/merge through the project exporter and importer', () => {
    const sourceCanvas = {
        nodes: [
            { id: 'start', type: 'technologicalStep', position: { x: 100, y: 0 }, data: { title: 'Старт' } },
            { id: 'split', type: 'branchBus', position: { x: 100, y: 120 }, data: { mode: 'split', branchCount: 2, branchType: 'OR' } },
            { id: 'left', type: 'logicalTransition', position: { x: 0, y: 240 }, data: { condition: 'route == "A"' } },
            { id: 'right', type: 'logicalTransition', position: { x: 240, y: 240 }, data: { condition: 'route == "B"' } },
            { id: 'merge', type: 'branchBus', position: { x: 100, y: 360 }, data: { mode: 'merge', branchCount: 2, branchType: 'OR' } },
            { id: 'finish', type: 'technologicalStep', position: { x: 100, y: 480 }, data: { title: 'Финиш' } }
        ],
        edges: [
            { id: 'e1', source: 'start', target: 'split' },
            { id: 'e2', source: 'split', target: 'left', sourceHandle: 'out-1' },
            { id: 'e3', source: 'split', target: 'right', sourceHandle: 'out-2' },
            { id: 'e4', source: 'left', target: 'merge', targetHandle: 'in-1' },
            { id: 'e5', source: 'right', target: 'merge', targetHandle: 'in-2' },
            { id: 'e6', source: 'merge', target: 'finish' }
        ]
    };

    const exported = validateAndConvert(sourceCanvas, 'OR Round Trip');
    const imported = importEplanerDocument(exported);
    const reExported = validateAndConvert(
        imported.rootCanvasData,
        imported.name,
        { graphId: 'root', nestedGraphs: imported.nestedGraphs }
    );

    assert.equal(imported.rootCanvasData.nodes.find(node => node.id === 'split').data.branchType, 'OR');
    assert.equal(imported.rootCanvasData.nodes.find(node => node.id === 'merge').data.branchType, 'OR');
    assert.equal(reExported.algorithm.steps.find(step => step.type === 'BRANCH_SPLIT').branches.length, 2);
    assert.equal(reExported.algorithm.steps.find(step => step.type === 'BRANCH_MERGE').sourceElementIds.length, 2);
});


test('lays out imported branching algorithms vertically with parallel branches side by side', () => {
    const imported = importEplanerDocument({
        procedureCode: 'VerticalBranchLayout',
        algorithm: {
            type: 'SEQUENTIAL_FLOW',
            steps: [
                { id: 'start', type: 'STEP', sequenceOrder: 1, name: 'Начало', nextElementId: 'split' },
                { id: 'split', type: 'BRANCH_SPLIT', branchType: 'AND', branches: ['left_transition', 'right_transition'] },
                { id: 'left_transition', type: 'TRANSITION', rules: { expression: 'left_ready' }, nextElementId: 'left_step' },
                { id: 'left_step', type: 'STEP', sequenceOrder: 4, name: 'Левая ветка', nextElementId: 'merge' },
                { id: 'right_transition', type: 'TRANSITION', rules: { expression: 'right_ready' }, nextElementId: 'right_step' },
                { id: 'right_step', type: 'STEP', sequenceOrder: 6, name: 'Правая ветка', nextElementId: 'merge' },
                { id: 'merge', type: 'BRANCH_MERGE', branchType: 'AND', sourceElementIds: ['left_step', 'right_step'], nextElementId: 'finish' },
                { id: 'finish', type: 'STEP', sequenceOrder: 8, name: 'Завершение', nextElementId: null }
            ]
        }
    });

    const positions = new Map(imported.rootCanvasData.nodes.map(node => [node.id, node.position]));
    assert.ok(positions.get('start').y < positions.get('split').y);
    assert.ok(positions.get('split').y < positions.get('left_transition').y);
    assert.equal(positions.get('left_transition').y, positions.get('right_transition').y);
    assert.ok(positions.get('left_transition').x < positions.get('right_transition').x);
    assert.equal(positions.get('left_step').y, positions.get('right_step').y);
    assert.ok(positions.get('left_step').y < positions.get('merge').y);
    assert.ok(positions.get('merge').y < positions.get('finish').y);
    assert.equal(imported.rootCanvasData.edges.length, 8);
});

test('lays out nested operation child graphs vertically as well', () => {
    const imported = importEplanerDocument({
        procedureCode: 'NestedVerticalLayout',
        algorithm: {
            type: 'SEQUENTIAL_FLOW',
            steps: [
                { id: 'root_start', type: 'STEP', sequenceOrder: 1, name: 'Старт', nextElementId: 'operation' },
                {
                    id: 'operation',
                    type: 'NESTED_OPERATION',
                    sequenceOrder: 2,
                    name: 'Пастеризация',
                    subGraph: { id: 'operation', title: 'Пастеризация', algorithm: makeLinearAlgorithm('nested') },
                    nextElementId: null
                }
            ]
        }
    });

    const childPositions = new Map(imported.nestedGraphs[0].raw_canvas_data.nodes.map(node => [node.id, node.position]));
    assert.ok(childPositions.get('nested_step_1').y < childPositions.get('nested_transition').y);
    assert.ok(childPositions.get('nested_transition').y < childPositions.get('nested_step_2').y);
});

test('top-down layout handles cycles without losing nodes or producing invalid coordinates', () => {
    const nodes = [
        { id: 'start', type: 'technologicalStep', width: 200, height: 80 },
        { id: 'loop', type: 'logicalTransition', width: 200, height: 40 },
        { id: 'branch', type: 'branchBus', width: 260, height: 40 },
        { id: 'back', type: 'technologicalStep', width: 200, height: 80 },
        { id: 'finish', type: 'technologicalStep', width: 200, height: 80 }
    ];
    const edges = [
        { source: 'start', target: 'loop' },
        { source: 'loop', target: 'branch' },
        { source: 'branch', target: 'back' },
        { source: 'back', target: 'loop' },
        { source: 'branch', target: 'finish' }
    ];

    const laidOut = layoutCanvasTopDown(nodes, edges);
    assert.equal(laidOut.nodes.length, nodes.length);
    assert.equal(laidOut.edges.length, edges.length);
    for (const node of laidOut.nodes) {
        assert.ok(Number.isFinite(node.position.x));
        assert.ok(Number.isFinite(node.position.y));
    }
    assert.ok(laidOut.nodes.find(node => node.id === 'start').position.y
        < laidOut.nodes.find(node => node.id === 'loop').position.y);
});
