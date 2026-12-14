import type { Edge, Node } from '@xyflow/react';

export type CycleValidationIssue = {
    code: 'ERR_CYCLE';
    nodeId?: string;
    message: string;
};

type GraphNode = Node;
type GraphEdge = Edge;

function isCycleComponent(component: string[], edges: GraphEdge[]): boolean {
    if (component.length > 1) return true;
    const onlyId = component[0];
    return edges.some(edge => edge.source === onlyId && edge.target === onlyId);
}

function getStronglyConnectedComponents(
    nodes: GraphNode[],
    edges: GraphEdge[]
): string[][] {
    const nodeIds = new Set(nodes.map(node => node.id));
    const adjacency = new Map<string, string[]>(nodes.map(node => [node.id, []]));

    for (const edge of edges) {
        if (nodeIds.has(edge.source) && nodeIds.has(edge.target)) {
            adjacency.get(edge.source)?.push(edge.target);
        }
    }

    let nextIndex = 0;
    const indexById = new Map<string, number>();
    const lowLinkById = new Map<string, number>();
    const stack: string[] = [];
    const onStack = new Set<string>();
    const components: string[][] = [];

    const visit = (id: string) => {
        indexById.set(id, nextIndex);
        lowLinkById.set(id, nextIndex);
        nextIndex += 1;
        stack.push(id);
        onStack.add(id);

        for (const targetId of adjacency.get(id) ?? []) {
            if (!indexById.has(targetId)) {
                visit(targetId);
                lowLinkById.set(
                    id,
                    Math.min(lowLinkById.get(id)!, lowLinkById.get(targetId)!)
                );
            } else if (onStack.has(targetId)) {
                lowLinkById.set(
                    id,
                    Math.min(lowLinkById.get(id)!, indexById.get(targetId)!)
                );
            }
        }

        if (lowLinkById.get(id) === indexById.get(id)) {
            const component: string[] = [];
            let current: string;
            do {
                current = stack.pop()!;
                onStack.delete(current);
                component.push(current);
            } while (current !== id);
            components.push(component);
        }
    };

    for (const node of nodes) {
        if (!indexById.has(node.id)) visit(node.id);
    }

    return components;
}

function hasCycleAfterRemoving(
    componentIds: string[],
    edges: GraphEdge[],
    removedIds: Set<string>
): boolean {
    const included = new Set(componentIds.filter(id => !removedIds.has(id)));
    if (included.size < 2) {
        return included.size === 1 && edges.some(
            edge => included.has(edge.source) && edge.source === edge.target
        );
    }

    const indegree = new Map<string, number>(
        [...included].map(id => [id, 0])
    );
    const adjacency = new Map<string, string[]>(
        [...included].map(id => [id, []])
    );

    for (const edge of edges) {
        if (included.has(edge.source) && included.has(edge.target)) {
            adjacency.get(edge.source)!.push(edge.target);
            indegree.set(edge.target, indegree.get(edge.target)! + 1);
        }
    }

    const queue = [...included].filter(id => indegree.get(id) === 0);
    let visitedCount = 0;

    while (queue.length > 0) {
        const id = queue.shift()!;
        visitedCount += 1;
        for (const targetId of adjacency.get(id) ?? []) {
            const next = indegree.get(targetId)! - 1;
            indegree.set(targetId, next);
            if (next === 0) queue.push(targetId);
        }
    }

    return visitedCount !== included.size;
}

function getTerminalNodesWithoutReentering(
    startId: string,
    componentIds: Set<string>,
    outgoing: Map<string, GraphEdge[]>,
    nodeById: Map<string, GraphNode>
): string[] | null {
    if (componentIds.has(startId)) return null;

    const queue = [startId];
    const visited = new Set<string>();
    const terminalIds = new Set<string>();

    while (queue.length > 0) {
        const id = queue.shift()!;
        if (visited.has(id)) continue;
        if (componentIds.has(id)) return null;
        visited.add(id);

        const terminalNode = nodeById.get(id);
        const nodeEdges = outgoing.get(id) ?? [];
        if (nodeEdges.length === 0) {
            const isTerminalStep = terminalNode?.type === 'technologicalStep';
            const isTerminalCondition = terminalNode?.type === 'logicalTransition' &&
                typeof terminalNode.data?.condition === 'string' &&
                terminalNode.data.condition.trim().length > 0;
            if (!isTerminalStep && !isTerminalCondition) return null;
            terminalIds.add(id);
            continue;
        }

        for (const edge of nodeEdges) {
            if (componentIds.has(edge.target)) return null;
            if (!visited.has(edge.target)) queue.push(edge.target);
        }
    }

    return terminalIds.size > 0 ? [...terminalIds] : null;
}

function isAlternativeSplit(node: GraphNode): boolean {
    if (node.type !== 'branchBus') return false;
    const mode = node.data?.mode === 'merge' ? 'merge' : 'split';
    const branchType = String(node.data?.branchType ?? '').trim().toUpperCase();
    return mode === 'split' && ['OR', 'ИЛИ', 'ALTERNATIVE'].includes(branchType);
}

/**
 * Checks the loop rule from workJS.md.
 * A valid cycle must:
 *  - pass through a Transition with a non-empty condition;
 *  - pass through an OR split bus on every loop path;
 *  - have an alternative bus branch that leaves the SCC and reaches a terminal Step
 *    or a terminal Transition with a non-empty condition.
 *
 * AND splits and arbitrary cycles are not accepted as terminating technological loops.
 */
export function analyzeCycleRules(
    nodes: GraphNode[],
    edges: GraphEdge[]
): { issues: CycleValidationIssue[]; terminalTransitionIds: Set<string> } {
    const logicalNodes = nodes.filter(node => node.type !== 'comment');
    const logicalIds = new Set(logicalNodes.map(node => node.id));
    const logicalEdges = edges.filter(edge =>
        !String(edge.id ?? '').startsWith('comment_edge_') &&
        logicalIds.has(edge.source) &&
        logicalIds.has(edge.target)
    );
    const nodeById = new Map(logicalNodes.map(node => [node.id, node]));
    const outgoing = new Map<string, GraphEdge[]>(
        logicalNodes.map(node => [node.id, []])
    );
    for (const edge of logicalEdges) outgoing.get(edge.source)?.push(edge);

    const issues: CycleValidationIssue[] = [];
    const terminalTransitionIds = new Set<string>();
    const components = getStronglyConnectedComponents(logicalNodes, logicalEdges);

    for (const component of components) {
        if (!isCycleComponent(component, logicalEdges)) continue;

        const componentSet = new Set(component);
        const componentNodes = component
            .map(id => nodeById.get(id)!)
            .filter(Boolean);
        const transitions = componentNodes.filter(
            node => node.type === 'logicalTransition'
        );

        if (transitions.length === 0) {
            issues.push({
                code: 'ERR_CYCLE',
                nodeId: component[0],
                message: 'Технологический цикл должен проходить через блок «Переход» с условием выхода.'
            });
            continue;
        }

        const transitionWithoutCondition = transitions.find(node =>
            typeof node.data?.condition !== 'string' || !node.data.condition.trim()
        );
        if (transitionWithoutCondition) {
            issues.push({
                code: 'ERR_CYCLE',
                nodeId: transitionWithoutCondition.id,
                message: 'Условие выхода из технологического цикла в блоке «Переход» не заполнено.'
            });
            continue;
        }

        if (hasCycleAfterRemoving(component, logicalEdges, new Set(transitions.map(node => node.id)))) {
            issues.push({
                code: 'ERR_CYCLE',
                nodeId: component[0],
                message: 'Каждая петля должна проходить через «Переход»; обнаружен обход цикла без условия.'
            });
            continue;
        }

        const eligibleExitBuses = [];
        for (const bus of componentNodes.filter(isAlternativeSplit)) {
            const busEdges = outgoing.get(bus.id) ?? [];
            const internalEdges = busEdges.filter(edge => componentSet.has(edge.target));
            const externalEdges = busEdges.filter(edge => !componentSet.has(edge.target));
            if (internalEdges.length === 0 || externalEdges.length === 0) continue;

            const busTerminalTransitionIds = new Set<string>();
            const allExternalBranchesTerminate = externalEdges.every(edge => {
                const terminalIds = getTerminalNodesWithoutReentering(
                    edge.target,
                    componentSet,
                    outgoing,
                    nodeById
                );
                if (!terminalIds) return false;
                for (const terminalId of terminalIds) {
                    if (nodeById.get(terminalId)?.type === 'logicalTransition') {
                        busTerminalTransitionIds.add(terminalId);
                    }
                }
                return true;
            });

            if (allExternalBranchesTerminate) {
                eligibleExitBuses.push(bus);
                for (const terminalId of busTerminalTransitionIds) {
                    terminalTransitionIds.add(terminalId);
                }
            }
        }

        if (eligibleExitBuses.length === 0) {
            issues.push({
                code: 'ERR_CYCLE',
                nodeId: component[0],
                message: 'Для выхода из цикла нужна шина разветвления типа «ИЛИ»: одна ветвь возвращает процесс в цикл, другая ведёт к конечному шагу или завершающему переходу с условием.'
            });
            continue;
        }

        if (hasCycleAfterRemoving(
            component,
            logicalEdges,
            new Set(eligibleExitBuses.map(node => node.id))
        )) {
            issues.push({
                code: 'ERR_CYCLE',
                nodeId: component[0],
                message: 'Обнаружена петля, которая обходит шину «ИЛИ» с выходной ветвью. Каждый цикл должен иметь путь завершения.'
            });
        }
    }

    return { issues, terminalTransitionIds };
}

export function validateCycleRules(nodes: GraphNode[], edges: GraphEdge[]): CycleValidationIssue[] {
    return analyzeCycleRules(nodes, edges).issues;
}
