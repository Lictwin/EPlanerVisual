import type { Node, Edge } from '@xyflow/react';
import { validateCycleRules } from './cycleRules';

export type ErrReason =
    | 'SAME_NODE'
    | 'STEP_TO_STEP'
    | 'TRANSITION_TO_TRANSITION'
    | 'CYCLE'
    | 'INVALID_BUS_HANDLE'
    | 'BUS_PORT_OCCUPIED';

export type ConnectionHandles = {
    sourceHandle?: string | null;
    targetHandle?: string | null;
};

export function canConnect(
    source: Node,
    target: Node,
    edges: Edge[],
    handles: ConnectionHandles = {},
    allNodes?: Node[]
): { ok: true } | { ok: false; reason: ErrReason } {
    if (source.type === 'comment' || target.type === 'comment') {
        return { ok: true };
    }

    if (source.id === target.id) {
        return { ok: false, reason: 'SAME_NODE' };
    }

    if (source.type === 'technologicalStep' && target.type === 'technologicalStep') {
        return { ok: false, reason: 'STEP_TO_STEP' };
    }

    if (source.type === 'logicalTransition' && target.type === 'logicalTransition') {
        return { ok: false, reason: 'TRANSITION_TO_TRANSITION' };
    }

    const sourceHandle = handles.sourceHandle;
    const targetHandle = handles.targetHandle;

    if (source.type === 'branchBus' && sourceHandle) {
        const mode = source.data?.mode === 'merge' ? 'merge' : 'split';
        const valid = mode === 'split'
            ? /^out-\d+$/.test(sourceHandle)
            : sourceHandle === 'out';
        if (!valid) return { ok: false, reason: 'INVALID_BUS_HANDLE' };
        if (edges.some(edge => edge.source === source.id && edge.sourceHandle === sourceHandle)) {
            return { ok: false, reason: 'BUS_PORT_OCCUPIED' };
        }
    }

    if (target.type === 'branchBus' && targetHandle) {
        const mode = target.data?.mode === 'merge' ? 'merge' : 'split';
        const valid = mode === 'split'
            ? targetHandle === 'in'
            : /^in-\d+$/.test(targetHandle);
        if (!valid) return { ok: false, reason: 'INVALID_BUS_HANDLE' };
        if (edges.some(edge => edge.target === target.id && edge.targetHandle === targetHandle)) {
            return { ok: false, reason: 'BUS_PORT_OCCUPIED' };
        }
    }

    const hasPath = (from: string, to: string, visited = new Set<string>()): boolean => {
        if (from === to) return true;
        if (visited.has(from)) return false;
        visited.add(from);
        return edges
            .filter(edge => edge.source === from)
            .some(edge => hasPath(edge.target, to, visited));
    };

    // A new edge closes a cycle only when target already has a path to source.
    // Keep the cycle only when the full resulting graph satisfies the strict
    // Transition + OR-exit-bus + reachable-terminal rules from the specification.
    if (hasPath(target.id, source.id)) {
        // Cycle validation needs every node in the current graph because the
        // loop may pass through intermediate Transition and BranchBus nodes.
        // Without that full context, fail closed instead of accidentally
        // accepting a cycle after silently omitting intermediate nodes.
        if (!allNodes) {
            return { ok: false, reason: 'CYCLE' };
        }

        const candidateEdge = {
            id: '__cycle_validation_candidate__',
            source: source.id,
            target: target.id,
            sourceHandle,
            targetHandle
        } as Edge;
        const cycleIssues = validateCycleRules(allNodes, [...edges, candidateEdge]);

        if (cycleIssues.length > 0) {
            return { ok: false, reason: 'CYCLE' };
        }
    }

    return { ok: true };
}
