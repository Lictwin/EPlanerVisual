import type { Node, Edge } from '@xyflow/react';
import { analyzeCycleRules } from './cycleRules';

export type ValidationError = {
    code: 'ERR_DISCONNECTED' | 'ERR_NO_ENTRY' | 'ERR_NO_EXIT' | 'ERR_CYCLE' | 'ERR_TRANSITION_WITHOUT_OUTPUT' | 'ERR_INVALID_BRANCH_BUS' | 'ERR_DUPLICATE_EXPORT_ID' | 'ERR_INVALID_EXPORT_ID';
    nodeId?: string;
    message: string;
};

export function validateGraph(nodes: Node[], edges: Edge[]): ValidationError[] {
    const errors: ValidationError[] = [];

    // Комментарии не являются частью технологического графа.
    const realNodes = nodes.filter(node => node.type !== 'comment');
    if (realNodes.length === 0) return errors;

    const realNodeIds = new Set(realNodes.map(node => node.id));
    const realEdges = edges.filter(edge =>
        !edge.id.startsWith('comment_edge_') &&
        realNodeIds.has(edge.source) &&
        realNodeIds.has(edge.target)
    );

    // 1. Изолированные блоки.
    realNodes.forEach(node => {
        const hasIncoming = realEdges.some(edge => edge.target === node.id);
        const hasOutgoing = realEdges.some(edge => edge.source === node.id);

        if (!hasIncoming && !hasOutgoing) {
            errors.push({
                code: 'ERR_DISCONNECTED',
                nodeId: node.id,
                message: 'Блок не подключён к схеме',
            });
        }
    });

    // 2. Ровно одна точка входа.
    const entries = realNodes.filter(node =>
        !realEdges.some(edge => edge.target === node.id)
    );

    if (entries.length !== 1) {
        const message = `Точек входа: ${entries.length}, нужна ровно одна`;
        if (entries.length > 0) {
            entries.forEach(node => errors.push({
                code: 'ERR_NO_ENTRY',
                nodeId: node.id,
                message,
            }));
        } else {
            errors.push({ code: 'ERR_NO_ENTRY', message });
        }
    }

    // 3. Ровно одна точка выхода.
    const exits = realNodes.filter(node =>
        !realEdges.some(edge => edge.source === node.id)
    );

    if (exits.length !== 1) {
        const message = `Точек выхода: ${exits.length}, нужна ровно одна`;
        if (exits.length > 0) {
            exits.forEach(node => errors.push({
                code: 'ERR_NO_EXIT',
                nodeId: node.id,
                message,
            }));
        } else {
            errors.push({ code: 'ERR_NO_EXIT', message });
        }
    }

    // 4. Анализ циклов нужен также для безопасного распознавания конечного
    // Transition на отдельной выходной ветви OR-шины.
    const cycleAnalysis = analyzeCycleRules(realNodes, realEdges);

    // 5. Validate stable export IDs separately from internal React Flow IDs.
    const exportIdOwners = new Map<string, string>();
    for (const node of realNodes) {
        const candidate = node.data?.exportId;
        if (candidate !== undefined && candidate !== null &&
            typeof candidate !== 'string') {
            errors.push({
                code: 'ERR_INVALID_EXPORT_ID',
                nodeId: node.id,
                message: `ID элемента "${node.id}" должен быть текстом`
            });
        }
        const exportId = typeof candidate === 'string' && candidate.trim()
            ? candidate.trim()
            : node.id;
        const existingOwner = exportIdOwners.get(exportId);
        if (existingOwner && existingOwner !== node.id) {
            errors.push({
                code: 'ERR_DUPLICATE_EXPORT_ID',
                nodeId: node.id,
                message: `ID для экспорта "${exportId}" повторяется у нескольких блоков`
            });
        } else {
            exportIdOwners.set(exportId, node.id);
        }
    }

    // 6. Структурные правила переходов и шин должны совпадать с backend.
    for (const node of realNodes) {
        const incomingCount = realEdges.filter(edge => edge.target === node.id).length;
        const outgoingCount = realEdges.filter(edge => edge.source === node.id).length;

        if (
            node.type === 'logicalTransition' &&
            outgoingCount === 0 &&
            !cycleAnalysis.terminalTransitionIds.has(node.id)
        ) {
            errors.push({
                code: 'ERR_TRANSITION_WITHOUT_OUTPUT',
                nodeId: node.id,
                message: `У перехода "${node.data?.condition || node.id}" отсутствует исходящая связь`
            });
        }

        if (node.type === 'branchBus') {
            const mode = node.data?.mode === 'merge' ? 'merge' : 'split';
            const isValid = mode === 'split'
                ? incomingCount === 1 && outgoingCount >= 2
                : incomingCount >= 2 && outgoingCount === 1;

            if (!isValid) {
                errors.push({
                    code: 'ERR_INVALID_BRANCH_BUS',
                    nodeId: node.id,
                    message: mode === 'split'
                        ? `Шина-разделитель "${node.id}" должна иметь одну входящую и минимум две исходящие связи`
                        : `Шина-объединитель "${node.id}" должна иметь минимум две входящие и одну исходящую связь`
                });
            }
        }
    }

    errors.push(...cycleAnalysis.issues);

    // Deduplicate by rule + node + message so one defect is shown once.
    return [...new Map(errors.map(error => [
        `${error.code}::${error.nodeId ?? ''}::${error.message}`,
        error
    ])).values()];
}
