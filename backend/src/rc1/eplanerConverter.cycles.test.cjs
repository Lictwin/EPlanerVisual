const { test } = require('node:test');
const assert = require('node:assert/strict');
const { validateAndConvert } = require('./eplanerConverter');

function step(id) {
    return {
        id,
        type: 'technologicalStep',
        data: { title: id }
    };
}

function transition(id) {
    return {
        id,
        type: 'logicalTransition',
        data: { condition: `${id}_exit_condition` }
    };
}

function bus(id, branchType = 'OR') {
    return {
        id,
        type: 'branchBus',
        data: { mode: 'split', branchCount: 2, branchType }
    };
}

function edge(source, target, sourceHandle) {
    return {
        id: `${source}_${target}`,
        source,
        target,
        ...(sourceHandle ? { sourceHandle } : {})
    };
}

function validLoopGraph(branchType = 'OR') {
    return {
        nodes: [
            step('entry'),
            transition('entry_transition'),
            step('loop_step'),
            transition('loop_transition'),
            bus('loop_bus', branchType),
            step('terminal_step')
        ],
        edges: [
            edge('entry', 'entry_transition'),
            edge('entry_transition', 'loop_step'),
            edge('loop_step', 'loop_transition'),
            edge('loop_transition', 'loop_bus'),
            edge('loop_bus', 'loop_step', 'out-1'),
            edge('loop_bus', 'terminal_step', 'out-2')
        ]
    };
}

test('разрешает технологический цикл через Transition и OR-шину с выходом к конечному шагу', () => {
    const result = validateAndConvert(validLoopGraph(), 'Loop_Procedure');
    const steps = result.algorithm.steps;

    const transitionStep = steps.find(item => item.id === 'loop_transition');
    const split = steps.find(item => item.id === 'loop_bus');

    assert.equal(transitionStep.type, 'TRANSITION');
    assert.equal(transitionStep.rules.expression, 'loop_transition_exit_condition');
    assert.equal(split.type, 'BRANCH_SPLIT');
    assert.equal(split.branchType, 'OR');
    assert.deepEqual(split.branches, ['loop_step', 'terminal_step']);
    assert.equal(steps.some(item => item.id === 'terminal_step'), true);
});

test('отклоняет цикл без блока Transition', () => {
    const graph = {
        nodes: [step('entry'), transition('entry_transition'), step('loop_step'), bus('loop_bus'), step('terminal_step')],
        edges: [
            edge('entry', 'entry_transition'),
            edge('entry_transition', 'loop_step'),
            edge('loop_step', 'loop_bus'),
            edge('loop_bus', 'loop_step', 'out-1'),
            edge('loop_bus', 'terminal_step', 'out-2')
        ]
    };

    assert.throws(
        () => validateAndConvert(graph, 'Loop_Without_Transition'),
        error => error.validationErrors.some(item => item.code === 'CYCLE')
    );
});

test('отклоняет OR-ветвь, которая заканчивается не на технологическом шаге', () => {
    const graph = validLoopGraph();
    const terminal = graph.nodes.find(node => node.id === 'terminal_step');
    terminal.type = 'nestedOperation';
    terminal.data = { title: 'Операция без продолжения' };

    assert.throws(
        () => validateAndConvert(graph, 'Loop_With_NonStep_Terminal'),
        error => error.validationErrors.some(item => item.code === 'CYCLE')
    );
});

test('отклоняет цикл без отдельной OR-ветви выхода', () => {
    const graph = {
        nodes: [step('entry'), transition('entry_transition'), step('loop_step'), transition('loop_transition')],
        edges: [
            edge('entry', 'entry_transition'),
            edge('entry_transition', 'loop_step'),
            edge('loop_step', 'loop_transition'),
            edge('loop_transition', 'loop_step')
        ]
    };

    assert.throws(
        () => validateAndConvert(graph, 'Loop_Without_Exit'),
        error => error.validationErrors.some(item => item.code === 'CYCLE')
    );
});

test('отклоняет AND-шину в качестве условия выхода из цикла', () => {
    assert.throws(
        () => validateAndConvert(validLoopGraph('AND'), 'Loop_With_And'),
        error => error.validationErrors.some(item => item.code === 'CYCLE')
    );
});

test('отклоняет дополнительную петлю, которая обходит Transition, даже если у основной петли есть выход', () => {
    // Основной цикл: loop_step -> loop_transition -> first_bus -> loop_step.
    // Боковой цикл extra_step <-> second_bus входит в ту же компоненту сильной
    // связности, но обходит все блоки Transition. У обеих шин разделения
    // при этом остаётся ровно по одной входящей связи.
    const graph = {
        nodes: [
            step('entry'),
            transition('entry_transition'),
            step('loop_step'),
            transition('loop_transition'),
            bus('first_bus', 'OR'),
            step('extra_step'),
            bus('second_bus', 'OR'),
            step('terminal_step')
        ],
        edges: [
            edge('entry', 'entry_transition'),
            edge('entry_transition', 'loop_step'),
            edge('loop_step', 'loop_transition'),
            edge('loop_transition', 'first_bus'),
            edge('first_bus', 'loop_step', 'out-1'),
            edge('first_bus', 'extra_step', 'out-2'),
            edge('first_bus', 'terminal_step', 'out-3'),
            edge('extra_step', 'second_bus'),
            edge('second_bus', 'extra_step', 'out-1'),
            edge('second_bus', 'loop_step', 'out-2'),
            edge('second_bus', 'terminal_step', 'out-3')
        ]
    };

    graph.nodes.find(node => node.id === 'first_bus').data.branchCount = 3;
    graph.nodes.find(node => node.id === 'second_bus').data.branchCount = 3;

    assert.throws(
        () => validateAndConvert(graph, 'Loop_Bypassing_Transition'),
        error => error.validationErrors.some(item => item.code === 'CYCLE')
    );
});

test('рекурсивный экспорт сохраняет корректный цикл во вложенном графе', () => {
    const rootGraph = {
        nodes: [
            step('root_step'),
            transition('root_transition'),
            {
                id: 'op1',
                type: 'nestedOperation',
                data: { title: 'Вложенный процесс', subGraphId: 'op1' }
            }
        ],
        edges: [
            edge('root_step', 'root_transition'),
            edge('root_transition', 'op1')
        ]
    };

    const result = validateAndConvert(rootGraph, 'Root_Procedure', {
        graphId: 'root',
        nestedGraphs: [{
            graph_id: 'op1',
            parent_id: 'root',
            operation_id: 'op1',
            title: 'Вложенный процесс',
            raw_canvas_data: validLoopGraph()
        }]
    });

    const operation = result.algorithm.steps.find(item => item.id === 'op1');
    assert.equal(operation.referenceSubGraphId, 'op1');
    const childSteps = operation.subGraph.algorithm.steps;
    assert.equal(childSteps.find(item => item.id === 'loop_bus').type, 'BRANCH_SPLIT');
    assert.equal(childSteps.find(item => item.id === 'loop_bus').branchType, 'OR');
    assert.equal(childSteps.find(item => item.id === 'loop_bus').branches.includes('loop_step'), true);
});


test('разрешает терминальный Переход с заполненным условием как выходную ветвь OR-цикла', () => {
    const graph = validLoopGraph();
    const terminal = graph.nodes.find(node => node.id === 'terminal_step');
    terminal.type = 'logicalTransition';
    terminal.data = { condition: 'PROCESS_FINISHED' };

    const result = validateAndConvert(graph, 'Loop_With_Terminal_Transition');
    const split = result.algorithm.steps.find(item => item.id === 'loop_bus');
    const terminalTransition = result.algorithm.steps.find(item => item.id === 'terminal_step');

    assert.equal(split.branchType, 'OR');
    assert.ok(split.branches.includes('loop_step'));
    assert.ok(split.branches.includes('terminal_step'));
    assert.equal(terminalTransition.type, 'TRANSITION');
    assert.equal(terminalTransition.rules.expression, 'PROCESS_FINISHED');
    assert.equal(terminalTransition.nextElementId, null);
});

test('отклоняет переход без исходящей связи, если он не является выходом OR-цикла', () => {
    const graph = {
        nodes: [step('entry'), transition('terminal_transition')],
        edges: [edge('entry', 'terminal_transition')]
    };

    assert.throws(
        () => validateAndConvert(graph, 'Dangling_Transition'),
        error => error.validationErrors.some(item => item.code === 'TRANSITION_WITHOUT_OUTPUT')
    );
});


test('последовательно использует пользовательские exportId в nextElementId и ссылках ветвей', () => {
    const graph = validLoopGraph();
    graph.nodes.find(node => node.id === 'entry').data.exportId = 'STEP_START';
    graph.nodes.find(node => node.id === 'entry_transition').data.exportId = 'TRANS_START';
    graph.nodes.find(node => node.id === 'loop_bus').data.exportId = 'BUS_LOOP';
    graph.nodes.find(node => node.id === 'terminal_step').data.exportId = 'STEP_FINISH';

    const result = validateAndConvert(graph, 'Loop_With_Export_IDs');
    const steps = result.algorithm.steps;
    const entry = steps.find(item => item.id === 'STEP_START');
    const split = steps.find(item => item.id === 'BUS_LOOP');
    const transition = steps.find(item => item.id === 'TRANS_START');

    assert.equal(entry.nextElementId, 'TRANS_START');
    assert.deepEqual(split.branches, ['loop_step', 'STEP_FINISH']);
    assert.equal(transition.nextElementId, 'loop_step');
});

test('экспортирует технологические переменные в конфигурации STEP', () => {
    const graph = validLoopGraph();
    graph.nodes.find(node => node.id === 'entry').data.variables = ['F_Milk_Level', 'P_Tank'];
    graph.nodes.find(node => node.id === 'entry').data.actionType = 'CIP_CLEANING';

    const result = validateAndConvert(graph, 'Loop_With_Variables');
    const entry = result.algorithm.steps.find(item => item.id === 'entry');
    assert.equal(entry.config.action, 'CIP_CLEANING');
    assert.deepEqual(entry.config.variables, ['F_Milk_Level', 'P_Tank']);
});

test('отклоняет повторяющиеся пользовательские exportId', () => {
    const graph = validLoopGraph();
    graph.nodes.find(node => node.id === 'entry').data.exportId = 'DUPLICATE';
    graph.nodes.find(node => node.id === 'loop_step').data.exportId = 'DUPLICATE';

    assert.throws(
        () => validateAndConvert(graph, 'Loop_With_Duplicate_Export_IDs'),
        error => error.validationErrors.some(item => item.code === 'ERR_DUPLICATE_EXPORT_ID')
    );
});
