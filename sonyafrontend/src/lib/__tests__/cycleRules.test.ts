import { describe, expect, it } from 'vitest';
import type { Edge, Node } from '@xyflow/react';
import { validateCycleRules } from '../cycleRules';
import { canConnect } from '../connectionRules';
import { validateGraph } from '../validateGraph';

const node = (
    id: string,
    type: string,
    data: Record<string, unknown> = {}
) => ({ id, type, position: { x: 0, y: 0 }, data }) as Node;

const edge = (source: string, target: string, sourceHandle?: string) => ({
    id: `${source}_${target}`,
    source,
    target,
    ...(sourceHandle ? { sourceHandle } : {})
}) as Edge;

function validLoop() {
    const nodes = [
        node('entry', 'technologicalStep', { title: 'Вход' }),
        node('entryTransition', 'logicalTransition', { condition: 'READY' }),
        node('loopStep', 'technologicalStep', { title: 'Повторяемый шаг' }),
        node('loopTransition', 'logicalTransition', { condition: 'LOOP_DONE' }),
        node('loopBus', 'branchBus', { mode: 'split', branchCount: 2, branchType: 'OR' }),
        node('terminal', 'technologicalStep', { title: 'Завершение' })
    ];
    const edges = [
        edge('entry', 'entryTransition'),
        edge('entryTransition', 'loopStep'),
        edge('loopStep', 'loopTransition'),
        edge('loopTransition', 'loopBus'),
        edge('loopBus', 'loopStep', 'out-1'),
        edge('loopBus', 'terminal', 'out-2')
    ];
    return { nodes, edges };
}

describe('Технологические циклы', () => {
    it('разрешает цикл через Transition и OR-шину с терминальной ветвью', () => {
        const graph = validLoop();
        expect(validateCycleRules(graph.nodes, graph.edges)).toEqual([]);
        expect(validateGraph(graph.nodes, graph.edges)).toEqual([]);
    });


    it('разрешает шину OR с одним входом и двумя выходами', () => {
        const graph = validLoop();
        expect(validateGraph(graph.nodes, graph.edges).some(
            error => error.code === 'ERR_INVALID_BRANCH_BUS'
        )).toBe(false);
    });

    it('показывает одну ошибку для шины OR, у которой только один выход', () => {
        const graph = validLoop();
        graph.edges = graph.edges.filter(
            item => !(item.source === 'loopBus' && item.target === 'terminal')
        );
        const errors = validateGraph(graph.nodes, graph.edges).filter(
            error => error.code === 'ERR_INVALID_BRANCH_BUS'
        );
        expect(errors).toHaveLength(1);
        expect(errors[0].nodeId).toBe('loopBus');
    });


    it('отклоняет повторяющиеся пользовательские ID экспорта', () => {
        const graph = validLoop();
        graph.nodes.find(item => item.id === 'entry')!.data.exportId = 'STEP_DUP';
        graph.nodes.find(item => item.id === 'loopStep')!.data.exportId = 'STEP_DUP';
        expect(validateGraph(graph.nodes, graph.edges).some(
            error => error.code === 'ERR_DUPLICATE_EXPORT_ID'
        )).toBe(true);
    });

    it('отклоняет цикл без Transition', () => {
        const nodes = [
            node('entry', 'technologicalStep'),
            node('loop', 'technologicalStep'),
            node('bus', 'branchBus', { mode: 'split', branchType: 'OR' }),
            node('terminal', 'technologicalStep')
        ];
        const edges = [
            edge('entry', 'loop'),
            edge('loop', 'bus'),
            edge('bus', 'loop', 'out-1'),
            edge('bus', 'terminal', 'out-2')
        ];
        expect(validateCycleRules(nodes, edges)).toHaveLength(1);
    });

    it('разрешает выходную ветвь OR, заканчивающуюся переходом с условием', () => {
        const graph = validLoop();
        const terminal = graph.nodes.find(item => item.id === 'terminal')!;
        terminal.type = 'logicalTransition';
        terminal.data = { condition: 'PROCESS_FINISHED' };

        expect(validateCycleRules(graph.nodes, graph.edges)).toEqual([]);
        expect(validateGraph(graph.nodes, graph.edges)).toEqual([]);
    });

    it('по-прежнему отклоняет переход без исходящей связи вне терминальной ветви OR-цикла', () => {
        const nodes = [
            node('entry', 'technologicalStep', { title: 'Вход' }),
            node('terminalTransition', 'logicalTransition', { condition: 'DONE' })
        ];
        const edges = [edge('entry', 'terminalTransition')];

        expect(validateCycleRules(nodes, edges)).toEqual([]);
        expect(validateGraph(nodes, edges).some(
            error => error.code === 'ERR_TRANSITION_WITHOUT_OUTPUT'
        )).toBe(true);
    });

    it('отклоняет цикл без OR-ветви, ведущей к завершению', () => {
        const nodes = [
            node('entry', 'technologicalStep'),
            node('loop', 'technologicalStep'),
            node('condition', 'logicalTransition', { condition: 'DONE' })
        ];
        const edges = [
            edge('entry', 'loop'),
            edge('loop', 'condition'),
            edge('condition', 'loop')
        ];
        expect(validateCycleRules(nodes, edges)).toHaveLength(1);
    });

    it('не разрешает AND-шину как выход из цикла', () => {
        const graph = validLoop();
        const bus = graph.nodes.find(item => item.id === 'loopBus')!;
        bus.data.branchType = 'AND';
        expect(validateCycleRules(graph.nodes, graph.edges)).toHaveLength(1);
    });

    it('отклоняет второй цикл внутри SCC, который обходит Transition', () => {
        const nodes = [
            node('entry', 'technologicalStep'),
            node('condition', 'logicalTransition', { condition: 'DONE' }),
            node('orBus', 'branchBus', { mode: 'split', branchType: 'OR' }),
            node('innerBus', 'branchBus', { mode: 'split', branchType: 'OR' }),
            node('terminal', 'technologicalStep')
        ];
        const edges = [
            edge('entry', 'condition'),
            edge('condition', 'orBus'),
            edge('orBus', 'innerBus', 'out-1'),
            edge('orBus', 'terminal', 'out-2'),
            edge('innerBus', 'condition', 'out-1'),
            edge('innerBus', 'orBus', 'out-2'),
            edge('innerBus', 'terminal', 'out-3')
        ];
        // The innerBus -> orBus -> innerBus loop bypasses the Transition.
        expect(validateCycleRules(nodes, edges).length).toBeGreaterThan(0);
    });

    it('разрешает добавить замыкающую связь, если результирующий цикл корректен', () => {
        const graph = validLoop();
        const edgesWithoutReturn = graph.edges.filter(
            item => !(item.source === 'loopBus' && item.target === 'loopStep')
        );
        const source = graph.nodes.find(item => item.id === 'loopBus')!;
        const target = graph.nodes.find(item => item.id === 'loopStep')!;

        const result = canConnect(
            source,
            target,
            edgesWithoutReturn,
            { sourceHandle: 'out-1' },
            graph.nodes
        );
        expect(result).toEqual({ ok: true });
    });


    it('без полного списка узлов безопасно запрещает замыкающее ребро', () => {
        const graph = validLoop();
        const edgesWithoutReturn = graph.edges.filter(
            item => !(item.source === 'loopBus' && item.target === 'loopStep')
        );
        const source = graph.nodes.find(item => item.id === 'loopBus')!;
        const target = graph.nodes.find(item => item.id === 'loopStep')!;

        expect(canConnect(source, target, edgesWithoutReturn, { sourceHandle: 'out-1' }))
            .toEqual({ ok: false, reason: 'CYCLE' });
    });

    it('по-прежнему запрещает произвольный цикл без терминального выхода', () => {
        const nodes = [
            node('entry', 'technologicalStep'),
            node('loop', 'technologicalStep'),
            node('condition', 'logicalTransition', { condition: 'DONE' })
        ];
        const edges = [
            edge('entry', 'loop'),
            edge('loop', 'condition')
        ];
        const result = canConnect(
            nodes[2],
            nodes[1],
            edges,
            {},
            nodes
        );
        expect(result).toEqual({ ok: false, reason: 'CYCLE' });
    });
});
