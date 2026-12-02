'use strict';

/**
 * Преобразует один граф React Flow в формат экспорта EPlaner.
 *
 * Параметр `options` необязателен: прежний вызов с двумя аргументами
 * продолжает работать. При полном экспорте передаётся `nestedGraphs`,
 * поэтому каждая NESTED_OPERATION сохраняет referenceSubGraphId и содержит
 * рекурсивно преобразованный дочерний граф в поле subGraph.
 *
 * В workJS.md определён referenceSubGraphId, но не описано встраивание
 * содержимого дочернего графа. Поле subGraph — расширение формата редактора,
 * которое делает экспорт самодостаточным; совместимость этого расширения
 * с целевым импортёром EPlaner требует отдельной проверки его схемы.
 */

const COMMENT_NODE_TYPE = 'comment';
const STEP_NODE_TYPE = 'technologicalStep';
const TRANSITION_NODE_TYPE = 'logicalTransition';
const OPERATION_NODE_TYPE = 'nestedOperation';
const BRANCH_BUS_NODE_TYPE = 'branchBus';
const SUPPORTED_NODE_TYPES = new Set([
    STEP_NODE_TYPE,
    TRANSITION_NODE_TYPE,
    OPERATION_NODE_TYPE,
    BRANCH_BUS_NODE_TYPE,
    COMMENT_NODE_TYPE
]);

// Сохраняем коды ошибок, которые используют существующие тесты и клиенты API.
// Новые ошибки экспорта вложенных графов используют коды ERR_*.
const LEGACY_ERROR_CODES = {
    ERR_DISCONNECTED_NODE: 'DISCONNECTED_NODE',
    ERR_STEP_TO_STEP: 'STEP_TO_STEP',
    ERR_TRANSITION_TO_TRANSITION: 'TRANSITION_TO_TRANSITION',
    ERR_STEP_TITLE_REQUIRED: 'EMPTY_STEP_NAME',
    ERR_TRANSITION_CONDITION_REQUIRED: 'EMPTY_CONDITION',
    ERR_TRANSITION_WITHOUT_INPUT: 'TRANSITION_WITHOUT_INPUT',
    ERR_TRANSITION_WITHOUT_OUTPUT: 'TRANSITION_WITHOUT_OUTPUT',
    ERR_CYCLE_DETECTED: 'CYCLE'
};

function createValidationError(code, message, nodeId) {
    const error = { code: LEGACY_ERROR_CODES[code] ?? code, message };
    if (nodeId) error.nodeId = nodeId;
    return error;
}

function throwValidationErrors(errors) {
    // Формируем предсказуемый ответ API: одно нарушение может быть обнаружено
    // несколькими проверками, но в ответе оно должно присутствовать один раз.
    const uniqueErrors = [...new Map(errors.map(item => [
        `${item.code ?? ''}::${item.nodeId ?? ''}::${item.message}`,
        item
    ])).values()];

    if (uniqueErrors.length === 0) return;

    const error = new Error(uniqueErrors.map(item => item.message).join('\n'));
    error.validationErrors = uniqueErrors;
    throw error;
}

function parseCanvasData(value, graphId) {
    let parsed = value;

    if (typeof parsed === 'string') {
        try {
            parsed = JSON.parse(parsed);
        } catch {
            const error = new Error(`Не удалось разобрать JSON вложенной схемы "${graphId}"`);
            error.validationErrors = [createValidationError(
                'ERR_INVALID_SUBGRAPH_JSON',
                error.message
            )];
            throw error;
        }
    }

    if (!parsed || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
        const error = new Error(`У вложенной схемы "${graphId}" отсутствуют массивы nodes/edges`);
        error.validationErrors = [createValidationError(
            'ERR_INVALID_SUBGRAPH_DATA',
            error.message
        )];
        throw error;
    }

    return parsed;
}

function normalizeNestedGraphs(nestedGraphs) {
    if (nestedGraphs instanceof Map) return nestedGraphs;

    const result = new Map();
    if (!Array.isArray(nestedGraphs)) return result;

    for (const row of nestedGraphs) {
        if (!row || typeof row.graph_id !== 'string' || !row.graph_id) continue;
        result.set(row.graph_id, {
            ...row,
            raw_canvas_data: row.raw_canvas_data
        });
    }

    return result;
}

function sortOutgoingEdges(edges) {
    return [...edges].sort((a, b) => {
        const aHandle = String(a.sourceHandle ?? '');
        const bHandle = String(b.sourceHandle ?? '');
        const aNumber = Number(aHandle.match(/(\d+)$/)?.[1] ?? Number.MAX_SAFE_INTEGER);
        const bNumber = Number(bHandle.match(/(\d+)$/)?.[1] ?? Number.MAX_SAFE_INTEGER);
        return aNumber - bNumber || aHandle.localeCompare(bHandle) || a.target.localeCompare(b.target);
    });
}

function getStronglyConnectedComponents(logicalNodes, outgoing) {
    let nextIndex = 0;
    const indexById = new Map();
    const lowLinkById = new Map();
    const stack = [];
    const onStack = new Set();
    const components = [];

    const visit = id => {
        indexById.set(id, nextIndex);
        lowLinkById.set(id, nextIndex);
        nextIndex += 1;
        stack.push(id);
        onStack.add(id);

        for (const edge of outgoing.get(id) ?? []) {
            const targetId = edge.target;
            if (!indexById.has(targetId)) {
                visit(targetId);
                lowLinkById.set(
                    id,
                    Math.min(lowLinkById.get(id), lowLinkById.get(targetId))
                );
            } else if (onStack.has(targetId)) {
                lowLinkById.set(
                    id,
                    Math.min(lowLinkById.get(id), indexById.get(targetId))
                );
            }
        }

        if (lowLinkById.get(id) === indexById.get(id)) {
            const component = [];
            let current;
            do {
                current = stack.pop();
                onStack.delete(current);
                component.push(current);
            } while (current !== id);
            components.push(component);
        }
    };

    for (const node of logicalNodes) {
        if (!indexById.has(node.id)) visit(node.id);
    }

    return components;
}

function hasCycleAfterRemoving(componentIds, outgoing, removedIds) {
    const included = new Set(componentIds.filter(id => !removedIds.has(id)));
    if (included.size < 2) {
        if (included.size === 0) return false;
        const onlyId = [...included][0];
        return (outgoing.get(onlyId) ?? []).some(edge => edge.target === onlyId);
    }

    const indegree = new Map([...included].map(id => [id, 0]));
    const adjacency = new Map([...included].map(id => [id, []]));

    for (const id of included) {
        for (const edge of outgoing.get(id) ?? []) {
            if (included.has(edge.target)) {
                adjacency.get(id).push(edge.target);
                indegree.set(edge.target, indegree.get(edge.target) + 1);
            }
        }
    }

    const queue = [...included].filter(id => indegree.get(id) === 0);
    let visitedCount = 0;
    while (queue.length > 0) {
        const id = queue.shift();
        visitedCount += 1;
        for (const targetId of adjacency.get(id) ?? []) {
            const next = indegree.get(targetId) - 1;
            indegree.set(targetId, next);
            if (next === 0) queue.push(targetId);
        }
    }

    return visitedCount !== included.size;
}

function getTerminalNodesWithoutReentering(startId, componentSet, outgoing, nodeMap) {
    if (componentSet.has(startId)) return null;

    const queue = [startId];
    const visited = new Set();
    const terminalIds = new Set();

    while (queue.length > 0) {
        const id = queue.shift();
        if (visited.has(id)) continue;
        if (componentSet.has(id)) return null;
        visited.add(id);

        const node = nodeMap.get(id);
        const nodeEdges = outgoing.get(id) ?? [];
        if (nodeEdges.length === 0) {
            // Цикл может завершаться конечным шагом или переходом, условие которого
            // явно обозначает условие завершения или выхода из цикла.
            const hasTerminalCondition = node?.type === TRANSITION_NODE_TYPE &&
                typeof node.data?.condition === 'string' &&
                node.data.condition.trim().length > 0;
            if (node?.type !== STEP_NODE_TYPE && !hasTerminalCondition) return null;
            terminalIds.add(id);
            continue;
        }

        for (const edge of nodeEdges) {
            // Ветвь выхода не должна возвращаться в ту же циклическую компоненту.
            if (componentSet.has(edge.target)) return null;
            if (!visited.has(edge.target)) queue.push(edge.target);
        }
    }

    return terminalIds.size > 0 ? terminalIds : null;
}

function validateCycleComponents(logicalNodes, outgoing) {
    const nodeMap = new Map(logicalNodes.map(node => [node.id, node]));
    const components = getStronglyConnectedComponents(logicalNodes, outgoing);
    const errors = [];
    const terminalTransitionIds = new Set();

    for (const component of components) {
        const componentSet = new Set(component);
        const isCyclic = component.length > 1 ||
            (outgoing.get(component[0]) ?? []).some(edge => edge.target === component[0]);
        if (!isCyclic) continue;

        const componentNodes = component.map(id => nodeMap.get(id)).filter(Boolean);
        const transitions = componentNodes.filter(node => node.type === TRANSITION_NODE_TYPE);

        if (transitions.length === 0) {
            errors.push(createValidationError(
                'ERR_CYCLE_DETECTED',
                `Технологический цикл (${component.join(', ')}) должен проходить через блок «Переход» с условием выхода`,
                component[0]
            ));
            continue;
        }

        const transitionWithoutCondition = transitions.find(node =>
            typeof node.data?.condition !== 'string' || !node.data.condition.trim()
        );
        if (transitionWithoutCondition) {
            errors.push(createValidationError(
                'ERR_CYCLE_DETECTED',
                `Условие выхода из технологического цикла в блоке «Переход» "${transitionWithoutCondition.id}" не заполнено`,
                transitionWithoutCondition.id
            ));
            continue;
        }

        if (hasCycleAfterRemoving(
            component,
            outgoing,
            new Set(transitions.map(node => node.id))
        )) {
            errors.push(createValidationError(
                'ERR_CYCLE_DETECTED',
                `В циклической области (${component.join(', ')}) найдена петля, обходящая все блоки «Переход» с условиями выхода`,
                component[0]
            ));
            continue;
        }

        const eligibleExitBuses = [];
        for (const node of componentNodes) {
            if (node.type !== BRANCH_BUS_NODE_TYPE) continue;
            const data = node.data ?? {};
            const mode = data.mode ?? 'split';
            const branchType = String(data.branchType ?? '').trim().toUpperCase();
            if (mode !== 'split' || !['OR', 'ИЛИ', 'ALTERNATIVE'].includes(branchType)) continue;

            const busEdges = outgoing.get(node.id) ?? [];
            const internalEdges = busEdges.filter(edge => componentSet.has(edge.target));
            const externalEdges = busEdges.filter(edge => !componentSet.has(edge.target));
            if (internalEdges.length === 0 || externalEdges.length === 0) continue;

            const busTerminalTransitionIds = new Set();
            const allExternalBranchesTerminate = externalEdges.every(edge => {
                const terminalIds = getTerminalNodesWithoutReentering(
                    edge.target,
                    componentSet,
                    outgoing,
                    nodeMap
                );
                if (!terminalIds) return false;
                for (const terminalId of terminalIds) {
                    if (nodeMap.get(terminalId)?.type === TRANSITION_NODE_TYPE) {
                        busTerminalTransitionIds.add(terminalId);
                    }
                }
                return true;
            });

            if (allExternalBranchesTerminate) {
                eligibleExitBuses.push(node);
                for (const terminalId of busTerminalTransitionIds) {
                    terminalTransitionIds.add(terminalId);
                }
            }
        }

        if (eligibleExitBuses.length === 0) {
            errors.push(createValidationError(
                'ERR_CYCLE_DETECTED',
                `Для выхода из цикла (${component.join(', ')}) нужна шина разветвления типа «ИЛИ»: одна ветвь возвращает процесс в цикл, другая ведёт к конечному шагу или завершающему переходу с условием`,
                component[0]
            ));
            continue;
        }

        if (hasCycleAfterRemoving(
            component,
            outgoing,
            new Set(eligibleExitBuses.map(node => node.id))
        )) {
            errors.push(createValidationError(
                'ERR_CYCLE_DETECTED',
                `В циклической области (${component.join(', ')}) найдена петля, обходящая шину «ИЛИ» с выходной ветвью`,
                component[0]
            ));
        }
    }

    return { components, errors, terminalTransitionIds };
}

function stableTopologicalOrderByComponents(logicalNodes, outgoing, components) {
    const nodeOrder = new Map(logicalNodes.map((node, index) => [node.id, index]));
    const componentByNode = new Map();
    components.forEach((component, index) => {
        component.forEach(id => componentByNode.set(id, index));
    });

    const componentOutgoing = new Map(components.map((_, index) => [index, new Set()]));
    const indegree = new Map(components.map((_, index) => [index, 0]));

    for (const [sourceId, edges] of outgoing) {
        const sourceComponent = componentByNode.get(sourceId);
        for (const edge of edges) {
            const targetComponent = componentByNode.get(edge.target);
            if (sourceComponent === targetComponent || targetComponent === undefined) continue;
            const targets = componentOutgoing.get(sourceComponent);
            if (!targets.has(targetComponent)) {
                targets.add(targetComponent);
                indegree.set(targetComponent, indegree.get(targetComponent) + 1);
            }
        }
    }

    const minOrder = components.map(component =>
        Math.min(...component.map(id => nodeOrder.get(id)))
    );
    const ready = components
        .map((_, index) => index)
        .filter(index => indegree.get(index) === 0);
    const sortedIds = [];

    while (ready.length > 0) {
        ready.sort((a, b) => minOrder[a] - minOrder[b]);
        const componentIndex = ready.shift();
        const component = [...components[componentIndex]].sort(
            (a, b) => nodeOrder.get(a) - nodeOrder.get(b)
        );
        sortedIds.push(...component);

        for (const targetComponent of componentOutgoing.get(componentIndex)) {
            const next = indegree.get(targetComponent) - 1;
            indegree.set(targetComponent, next);
            if (next === 0) ready.push(targetComponent);
        }
    }

    return sortedIds;
}

/**
 * Проверяет один граф и упорядочивает его узлы топологически.
 * Если передан options.nestedGraphs, дочерние графы преобразуются рекурсивно.
 */
function validateAndConvert(rawCanvasData, procedureName, options) {
    const settings = options ?? null;
    const graphId = settings?.graphId ?? 'root';
    const nestedGraphs = settings
        ? normalizeNestedGraphs(settings.nestedGraphs)
        : null;
    const recursionPath = settings?.recursionPath ?? [];

    if (!rawCanvasData || !Array.isArray(rawCanvasData.nodes) || !Array.isArray(rawCanvasData.edges)) {
        const error = new Error('Некорректная структура схемы: нужны массивы nodes и edges');
        error.validationErrors = [createValidationError(
            'ERR_INVALID_CANVAS_DATA',
            'Некорректная структура схемы: нужны массивы nodes и edges'
        )];
        throw error;
    }

    if (recursionPath.includes(graphId)) {
        const error = new Error(`Обнаружена циклическая вложенность графов: ${[...recursionPath, graphId].join(' → ')}`);
        error.validationErrors = [createValidationError(
            'ERR_NESTED_GRAPH_CYCLE',
            error.message
        )];
        throw error;
    }

    const allNodes = rawCanvasData.nodes;
    const allEdges = rawCanvasData.edges;
    const nodeMap = new Map();
    const errors = [];

    allNodes.forEach((node, index) => {
        if (!node || typeof node.id !== 'string' || !node.id.trim()) {
            errors.push(createValidationError(
                'ERR_INVALID_NODE_ID',
                `У блока с индексом ${index} отсутствует корректный ID`
            ));
            return;
        }

        if (nodeMap.has(node.id)) {
            errors.push(createValidationError(
                'ERR_DUPLICATE_NODE_ID',
                `Повторяется ID блока "${node.id}"`,
                node.id
            ));
            return;
        }

        if (!SUPPORTED_NODE_TYPES.has(node.type)) {
            errors.push(createValidationError(
                'ERR_UNKNOWN_NODE_TYPE',
                `Неизвестный тип блока "${node.type ?? 'undefined'}"`,
                node.id
            ));
            return;
        }

        nodeMap.set(node.id, node);
    });

    const logicalNodes = allNodes.filter(node =>
        node && node.type !== COMMENT_NODE_TYPE && nodeMap.has(node.id)
    );
    const logicalNodeIds = new Set(logicalNodes.map(node => node.id));

    // Внутренние ID React Flow остаются неизменными для связей в базе данных.
    // Поле exportId позволяет задать внешний ID элемента, не меняя внутренние
    // ссылки; при экспорте все связи преобразуются с учётом внешних ID.
    const exportIdByNodeId = new Map();
    const exportIdOwner = new Map();
    for (const node of logicalNodes) {
        const rawExportId = node.data?.exportId;
        if (rawExportId !== undefined && rawExportId !== null && typeof rawExportId !== 'string') {
            errors.push(createValidationError(
                'ERR_INVALID_EXPORT_ID',
                `ID элемента "${node.id}" должен быть текстом`,
                node.id
            ));
        }
        const exportId = typeof rawExportId === 'string' && rawExportId.trim()
            ? rawExportId.trim()
            : node.id;
        const existingOwner = exportIdOwner.get(exportId);
        if (existingOwner && existingOwner !== node.id) {
            errors.push(createValidationError(
                'ERR_DUPLICATE_EXPORT_ID',
                `ID для экспорта "${exportId}" повторяется у нескольких блоков`,
                node.id
            ));
        } else {
            exportIdOwner.set(exportId, node.id);
        }
        exportIdByNodeId.set(node.id, exportId);
    }

    // Комментарии и связи с ними являются визуальными пометками, а не частью алгоритма.
    const logicalEdges = allEdges.filter(edge => {
        if (!edge || typeof edge.source !== 'string' || typeof edge.target !== 'string') {
            errors.push(createValidationError(
                'ERR_INVALID_EDGE',
                'Обнаружена связь без корректных source/target'
            ));
            return false;
        }

        const source = nodeMap.get(edge.source);
        const target = nodeMap.get(edge.target);

        if (source?.type === COMMENT_NODE_TYPE || target?.type === COMMENT_NODE_TYPE) {
            return false;
        }

        if (!source || !target) {
            errors.push(createValidationError(
                'ERR_EDGE_NODE_NOT_FOUND',
                `Связь "${edge.id ?? ''}" ссылается на отсутствующий блок`
            ));
            return false;
        }

        return logicalNodeIds.has(edge.source) && logicalNodeIds.has(edge.target);
    });

    const incoming = new Map(logicalNodes.map(node => [node.id, []]));
    const outgoing = new Map(logicalNodes.map(node => [node.id, []]));

    logicalEdges.forEach(edge => {
        incoming.get(edge.target)?.push(edge);
        outgoing.get(edge.source)?.push(edge);

        const source = nodeMap.get(edge.source);
        const target = nodeMap.get(edge.target);

        if (source?.type === STEP_NODE_TYPE && target?.type === STEP_NODE_TYPE) {
            errors.push(createValidationError(
                'ERR_STEP_TO_STEP',
                'Нельзя соединять Шаг напрямую с Шагом: между ними нужен Переход',
                source.id
            ));
        }

        if (source?.type === TRANSITION_NODE_TYPE && target?.type === TRANSITION_NODE_TYPE) {
            errors.push(createValidationError(
                'ERR_TRANSITION_TO_TRANSITION',
                'Нельзя соединять Переход напрямую с Переходом',
                source.id
            ));
        }
    });

    const cycleAnalysis = validateCycleComponents(logicalNodes, outgoing);

    for (const node of logicalNodes) {
        const data = node.data ?? {};
        const nodeIncoming = incoming.get(node.id) ?? [];
        const nodeOutgoing = outgoing.get(node.id) ?? [];

        if (nodeIncoming.length === 0 && nodeOutgoing.length === 0) {
            errors.push(createValidationError(
                'ERR_DISCONNECTED_NODE',
                `Блок "${data.title || node.id}" не подключён к схеме`,
                node.id
            ));
        }

        if (node.type === STEP_NODE_TYPE) {
            if (typeof data.title !== 'string' || !data.title.trim()) {
                errors.push(createValidationError(
                    'ERR_STEP_TITLE_REQUIRED',
                    `У шага "${node.id}" не заполнено название`,
                    node.id
                ));
            }
            if (nodeOutgoing.length > 1) {
                errors.push(createValidationError(
                    'ERR_STEP_MULTIPLE_OUTGOING',
                    `Из шага "${data.title || node.id}" выходит несколько связей. Используйте шину ветвления`,
                    node.id
                ));
            }
        }

        if (node.type === TRANSITION_NODE_TYPE) {
            if (typeof data.condition !== 'string' || !data.condition.trim()) {
                errors.push(createValidationError(
                    'ERR_TRANSITION_CONDITION_REQUIRED',
                    `У перехода "${node.id}" не заполнено условие`,
                    node.id
                ));
            }
            if (nodeIncoming.length === 0) {
                errors.push(createValidationError(
                    'ERR_TRANSITION_WITHOUT_INPUT',
                    `У перехода "${node.id}" отсутствует входящая связь`,
                    node.id
                ));
            }
            if (nodeOutgoing.length === 0 && !cycleAnalysis.terminalTransitionIds.has(node.id)) {
                errors.push(createValidationError(
                    'ERR_TRANSITION_WITHOUT_OUTPUT',
                    `У перехода "${node.id}" отсутствует исходящая связь`,
                    node.id
                ));
            }
            if (nodeOutgoing.length > 1) {
                errors.push(createValidationError(
                    'ERR_TRANSITION_MULTIPLE_OUTGOING',
                    `Из перехода "${node.id}" выходит несколько связей. Используйте шину ветвления`,
                    node.id
                ));
            }
        }

        if (node.type === OPERATION_NODE_TYPE) {
            if (typeof data.title !== 'string' || !data.title.trim()) {
                errors.push(createValidationError(
                    'ERR_OPERATION_TITLE_REQUIRED',
                    `У вложенной операции "${node.id}" не заполнено название`,
                    node.id
                ));
            }
            if (nodeOutgoing.length > 1) {
                errors.push(createValidationError(
                    'ERR_OPERATION_MULTIPLE_OUTGOING',
                    `Из операции "${data.title || node.id}" выходит несколько связей. Используйте шину ветвления`,
                    node.id
                ));
            }
        }

        if (node.type === BRANCH_BUS_NODE_TYPE) {
            const mode = data.mode ?? 'split';

            if (mode === 'split') {
                if (nodeIncoming.length !== 1 || nodeOutgoing.length < 2 || nodeOutgoing.length > 8) {
                    errors.push(createValidationError(
                        'ERR_INVALID_BRANCH_SPLIT',
                        `Шина-разделитель "${node.id}" должна иметь одну входящую и от 2 до 8 исходящих связей`,
                        node.id
                    ));
                }
            } else if (mode === 'merge') {
                if (nodeIncoming.length < 2 || nodeIncoming.length > 8 || nodeOutgoing.length !== 1) {
                    errors.push(createValidationError(
                        'ERR_INVALID_BRANCH_MERGE',
                        `Шина-объединитель "${node.id}" должна иметь от 2 до 8 входящих и одну исходящую связь`,
                        node.id
                    ));
                }
            } else {
                errors.push(createValidationError(
                    'ERR_INVALID_BRANCH_MODE',
                    `У шины "${node.id}" неизвестный режим "${mode}"`,
                    node.id
                ));
            }
        }
    }

    throwValidationErrors(errors);

    // Проверяем циклы до упорядочивания. Допустимый технологический цикл — это
    // сильно связная компонента под управлением условий Transition и OR-шины,
    // у которой отдельная ветвь ведёт к конечному Step или Transition с условием.
    throwValidationErrors(cycleAnalysis.errors);

    // Упорядочиваем граф компонент сильной связности. Узлы внутри допустимого
    // цикла сохраняют исходный порядок холста; ссылки между ними остаются по ID
    // и тем самым представляют обратные переходы цикла.
    const sortedIds = stableTopologicalOrderByComponents(
        logicalNodes,
        outgoing,
        cycleAnalysis.components
    );

    const steps = sortedIds.map((nodeId, index) => {
        const node = nodeMap.get(nodeId);
        const data = node.data ?? {};
        const nodeIncoming = incoming.get(nodeId) ?? [];
        const nodeOutgoing = sortOutgoingEdges(outgoing.get(nodeId) ?? []);
        const nextElementId = nodeOutgoing.length === 1
            ? exportIdByNodeId.get(nodeOutgoing[0].target)
            : null;
        const exportId = exportIdByNodeId.get(nodeId);

        if (node.type === STEP_NODE_TYPE) {
            const config = {};
            if (typeof data.actionType === 'string' && data.actionType.trim()) {
                config.action = data.actionType.trim();
            }
            const variables = Array.isArray(data.variables)
                ? data.variables
                    .filter(value => typeof value === 'string')
                    .map(value => value.trim())
                    .filter(Boolean)
                : typeof data.variables === 'string'
                    ? data.variables.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean)
                    : [];
            if (variables.length > 0) config.variables = [...new Set(variables)];

            return {
                id: exportId,
                sequenceOrder: index + 1,
                name: data.title,
                type: 'STEP',
                config,
                nextElementId
            };
        }

        if (node.type === TRANSITION_NODE_TYPE) {
            const rules = { expression: data.condition };
            const timeout = data.timeout ?? data.maxWaitTimeSeconds;
            if (timeout !== undefined && timeout !== null && timeout !== '') {
                const seconds = Number(timeout);
                if (Number.isFinite(seconds) && seconds >= 0) {
                    rules.maxWaitTimeSeconds = seconds;
                }
            }

            return {
                id: exportId,
                sequenceOrder: index + 1,
                type: 'TRANSITION',
                rules,
                nextElementId
            };
        }

        if (node.type === OPERATION_NODE_TYPE) {
            const operation = {
                id: exportId,
                sequenceOrder: index + 1,
                name: data.title,
                type: 'NESTED_OPERATION',
                referenceSubGraphId: data.subGraphId || node.id,
                nextElementId
            };

            if (settings) {
                const childGraph = nestedGraphs.get(node.id);

                if (!childGraph) {
                    const error = new Error(
                        `Для вложенной операции "${data.title || node.id}" не найдена сохранённая дочерняя схема. Откройте операцию и сохраните её содержимое перед экспортом.`
                    );
                    error.validationErrors = [createValidationError(
                        'ERR_MISSING_SUBGRAPH',
                        error.message,
                        node.id
                    )];
                    throw error;
                }

                if (String(childGraph.parent_id) !== String(graphId)) {
                    const error = new Error(
                        `Дочерняя схема "${childGraph.graph_id}" привязана к другому родительскому графу.`
                    );
                    error.validationErrors = [createValidationError(
                        'ERR_SUBGRAPH_PARENT_MISMATCH',
                        error.message,
                        node.id
                    )];
                    throw error;
                }

                if (childGraph.operation_id && String(childGraph.operation_id) !== node.id) {
                    const error = new Error(
                        `Идентификатор операции для вложенной схемы "${childGraph.graph_id}" не совпадает с ID блока "${node.id}".`
                    );
                    error.validationErrors = [createValidationError(
                        'ERR_SUBGRAPH_OPERATION_MISMATCH',
                        error.message,
                        node.id
                    )];
                    throw error;
                }

                const childCanvasData = parseCanvasData(
                    childGraph.raw_canvas_data,
                    childGraph.graph_id
                );
                const childExport = validateAndConvert(
                    childCanvasData,
                    `${procedureName}/${childGraph.title || data.title || node.id}`,
                    {
                        graphId: childGraph.graph_id,
                        nestedGraphs,
                        recursionPath: [...recursionPath, graphId]
                    }
                );

                // Сохраняем ссылку на дочерний граф из родительской записи и встраиваем
                // полностью преобразованный алгоритм, чтобы экспорт был самодостаточным.
                operation.referenceSubGraphId = childGraph.graph_id;
                operation.subGraph = {
                    id: childGraph.graph_id,
                    title: data.title || childGraph.title,
                    algorithm: childExport.algorithm
                };
            }

            return operation;
        }

        if (node.type === BRANCH_BUS_NODE_TYPE) {
            const mode = data.mode ?? 'split';
            const branchType = data.branchType;

            if (mode === 'split') {
                const result = {
                    id: exportId,
                    sequenceOrder: index + 1,
                    type: 'BRANCH_SPLIT',
                    mode,
                    branchCount: nodeOutgoing.length,
                    branches: nodeOutgoing.map(edge => exportIdByNodeId.get(edge.target)),
                    nextElementId: null
                };
                if (branchType !== undefined) result.branchType = branchType;
                return result;
            }

            const result = {
                id: exportId,
                sequenceOrder: index + 1,
                type: 'BRANCH_MERGE',
                mode,
                branchCount: nodeIncoming.length,
                sourceElementIds: nodeIncoming.map(edge => exportIdByNodeId.get(edge.source)),
                nextElementId
            };
            if (branchType !== undefined) result.branchType = branchType;
            return result;
        }

        // Для всех поддерживаемых типов узлов выше задано явное преобразование.
    }).filter(Boolean);

    return {
        schemaVersion: '2026.1',
        procedureCode: procedureName,
        timestamp: new Date().toISOString(),
        algorithm: {
            type: 'SEQUENTIAL_FLOW',
            steps
        }
    };
}

module.exports = {
    validateAndConvert
};
