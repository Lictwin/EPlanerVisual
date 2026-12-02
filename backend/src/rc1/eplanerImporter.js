'use strict';

const { validateAndConvert } = require('./eplanerConverter');

const SUPPORTED_CANVAS_NODE_TYPES = new Set([
    'technologicalStep',
    'logicalTransition',
    'nestedOperation',
    'branchBus',
    'comment'
]);

const TYPE_MAP = {
    STEP: 'technologicalStep',
    TRANSITION: 'logicalTransition',
    NESTED_OPERATION: 'nestedOperation',
    BRANCH_SPLIT: 'branchBus',
    BRANCH_MERGE: 'branchBus'
};

class ImportFormatError extends Error {
    constructor(message, code = 'ERR_INVALID_IMPORT') {
        super(message);
        this.name = 'ImportFormatError';
        this.code = code;
    }
}

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseDocument(input) {
    if (typeof input === 'string') {
        try {
            return JSON.parse(input);
        } catch {
            throw new ImportFormatError('Файл содержит некорректный JSON.', 'ERR_INVALID_JSON');
        }
    }

    if (!isRecord(input)) {
        throw new ImportFormatError('JSON должен содержать объект схемы.');
    }

    return input;
}

function cleanName(value, fallback) {
    if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 200);
    return fallback;
}

function normalizeBranchType(value) {
    if (value === undefined || value === null || value === '') return 'AND';
    const normalized = String(value).trim().toUpperCase();
    if (['AND', 'И', 'PARALLEL'].includes(normalized)) return 'AND';
    if (['OR', 'ИЛИ', 'ALTERNATIVE'].includes(normalized)) return 'OR';
    throw new ImportFormatError(`Неизвестный тип ветвления "${value}". Допустимы AND и OR.`, 'ERR_INVALID_BRANCH_TYPE');
}

function parseCanvasPayload(value, graphLabel) {
    if (typeof value === 'string') {
        try {
            return JSON.parse(value);
        } catch {
            throw new ImportFormatError(`В ${graphLabel} содержится некорректный JSON.`, 'ERR_INVALID_CANVAS_JSON');
        }
    }
    return value;
}

function normalizeCanvasData(value, graphLabel = 'схема') {
    value = parseCanvasPayload(value, graphLabel);
    if (!isRecord(value) || !Array.isArray(value.nodes) || !Array.isArray(value.edges)) {
        throw new ImportFormatError(`В ${graphLabel} должны присутствовать массивы nodes и edges.`, 'ERR_INVALID_CANVAS_DATA');
    }

    if (value.nodes.length > 5000 || value.edges.length > 10000) {
        throw new ImportFormatError(`В ${graphLabel} превышен допустимый размер (5000 блоков / 10000 связей).`, 'ERR_IMPORT_LIMIT');
    }

    const ids = new Set();
    const nodes = value.nodes.map((node, index) => {
        if (!isRecord(node) || typeof node.id !== 'string' || !node.id.trim()) {
            throw new ImportFormatError(`У блока №${index + 1} в ${graphLabel} отсутствует строковый ID.`, 'ERR_INVALID_NODE_ID');
        }
        if (ids.has(node.id)) {
            throw new ImportFormatError(`В ${graphLabel} повторяется ID блока "${node.id}".`, 'ERR_DUPLICATE_NODE_ID');
        }
        if (!SUPPORTED_CANVAS_NODE_TYPES.has(node.type)) {
            throw new ImportFormatError(`Блок "${node.id}" имеет неподдерживаемый тип "${node.type}".`, 'ERR_UNKNOWN_NODE_TYPE');
        }
        ids.add(node.id);

        const hasPosition = Object.prototype.hasOwnProperty.call(node, 'position');
        if (hasPosition && !isRecord(node.position)) {
            throw new ImportFormatError(`У блока "${node.id}" в ${graphLabel} некорректная позиция.`, 'ERR_INVALID_NODE_POSITION');
        }
        const position = hasPosition ? node.position : null;
        if (position && (!Number.isFinite(position.x) || !Number.isFinite(position.y))) {
            throw new ImportFormatError(`Координаты блока "${node.id}" в ${graphLabel} должны быть конечными числами.`, 'ERR_INVALID_NODE_POSITION');
        }
        const data = isRecord(node.data) ? node.data : {};
        const normalizedNode = {
            ...node,
            // Для экспортного EPlaner JSON координат нет: тогда раскладка
            // строится по топологии. Если координаты присланы, они обязаны
            // быть конечными числами и не исправляются молча.
            position: position ? { x: position.x, y: position.y } : {
                x: (index % 3) * 260,
                y: Math.floor(index / 3) * 160
            },
            data: { ...data }
        };
        delete normalizedNode.selected;
        delete normalizedNode.dragging;
        delete normalizedNode.resizing;
        delete normalizedNode.measured;
        return normalizedNode;
    });

    const edgeIds = new Set();
    const edges = value.edges.map((edge, index) => {
        if (!isRecord(edge) || typeof edge.source !== 'string' || typeof edge.target !== 'string') {
            throw new ImportFormatError(`Связь №${index + 1} в ${graphLabel} должна содержать source и target.`, 'ERR_INVALID_EDGE');
        }
        if (!ids.has(edge.source) || !ids.has(edge.target)) {
            throw new ImportFormatError(`Связь №${index + 1} в ${graphLabel} ссылается на отсутствующий блок.`, 'ERR_EDGE_NODE_NOT_FOUND');
        }

        const id = typeof edge.id === 'string' && edge.id.trim()
            ? edge.id
            : `import_edge_${index + 1}`;
        if (edgeIds.has(id)) {
            throw new ImportFormatError(`В ${graphLabel} повторяется ID связи "${id}".`, 'ERR_DUPLICATE_EDGE_ID');
        }
        edgeIds.add(id);

        const normalizedEdge = {
            ...edge,
            id,
            type: typeof edge.type === 'string' ? edge.type : 'smoothstep'
        };
        delete normalizedEdge.selected;
        return normalizedEdge;
    });

    // Сохраняем привязку комментария только тогда, когда целевой блок существует.
    const normalizedNodes = nodes.map(node => {
        if (node.type !== 'comment' || typeof node.data.attachedTo !== 'string') return node;
        if (ids.has(node.data.attachedTo)) return node;
        const { attachedTo: _ignored, ...data } = node.data;
        return { ...node, data };
    });

    return { nodes: normalizedNodes, edges };
}

/**
 * Восстанавливает читаемую вертикальную раскладку холста из экспорта EPlaner.
 * Формат экспорта содержит топологию графа, но не координаты React Flow.
 * Слоистая раскладка по максимальному пути сохраняет основной процесс
 * вертикальным, а параллельные ветви размещает в одном горизонтальном ряду.
 * Циклы обрабатываются однократным обходом оставшихся узлов, поэтому
 * раскладка завершается и не изменяет состав связей.
 */
function layoutCanvasTopDown(nodes, edges, options = {}) {
    if (!Array.isArray(nodes) || nodes.length === 0) return { nodes: [], edges };

    const centerX = Number.isFinite(options.centerX) ? options.centerX : 520;
    const startY = Number.isFinite(options.startY) ? options.startY : 100;
    const columnGap = Number.isFinite(options.columnGap) ? options.columnGap : 140;
    const rowGap = Number.isFinite(options.rowGap) ? options.rowGap : 110;

    const nodeById = new Map(nodes.map(node => [node.id, node]));
    const nodeOrder = new Map(nodes.map((node, index) => [node.id, index]));
    const outgoing = new Map(nodes.map(node => [node.id, []]));
    const incoming = new Map(nodes.map(node => [node.id, []]));
    const remainingInDegree = new Map(nodes.map(node => [node.id, 0]));

    for (const edge of edges) {
        if (!nodeById.has(edge.source) || !nodeById.has(edge.target)) continue;
        outgoing.get(edge.source).push(edge.target);
        incoming.get(edge.target).push(edge.source);
        remainingInDegree.set(edge.target, remainingInDegree.get(edge.target) + 1);
    }

    // Алгоритм Кана назначает слои по самому длинному пути для ациклических частей.
    const ranks = new Map();
    const queue = [];
    for (const node of nodes) {
        if (remainingInDegree.get(node.id) === 0) {
            ranks.set(node.id, 0);
            queue.push(node.id);
        }
    }

    let queueIndex = 0;
    while (queueIndex < queue.length) {
        const sourceId = queue[queueIndex++];
        const nextRank = ranks.get(sourceId) + 1;
        for (const targetId of outgoing.get(sourceId)) {
            ranks.set(targetId, Math.max(ranks.get(targetId) ?? 0, nextRank));
            const nextDegree = remainingInDegree.get(targetId) - 1;
            remainingInDegree.set(targetId, nextDegree);
            if (nextDegree === 0) queue.push(targetId);
        }
    }

    // Корректный технологический цикл может остаться вне ациклического обхода.
    // Назначаем оставшимся компонентам детерминированные уровни и посещаем
    // каждый узел только один раз, чтобы не зациклить расчёт раскладки.
    while (ranks.size < nodes.length) {
        const seed = nodes.find(node => !ranks.has(node.id));
        if (!seed) break;
        const predecessorRanks = incoming.get(seed.id)
            .map(sourceId => ranks.get(sourceId))
            .filter(Number.isFinite);
        const seedRank = predecessorRanks.length > 0
            ? Math.max(...predecessorRanks) + 1
            : 0;
        ranks.set(seed.id, seedRank);

        const pending = [seed.id];
        let pendingIndex = 0;
        while (pendingIndex < pending.length) {
            const sourceId = pending[pendingIndex++];
            const nextRank = ranks.get(sourceId) + 1;
            for (const targetId of outgoing.get(sourceId)) {
                if (ranks.has(targetId)) continue;
                ranks.set(targetId, nextRank);
                pending.push(targetId);
            }
        }
    }

    const layers = new Map();
    for (const node of nodes) {
        const rank = ranks.get(node.id) ?? 0;
        if (!layers.has(rank)) layers.set(rank, []);
        layers.get(rank).push(node);
    }

    let y = startY;
    const positioned = new Map();
    const sortedRanks = [...layers.keys()].sort((a, b) => a - b);

    for (const rank of sortedRanks) {
        // Сохраняем исходный порядок элементов внутри слоя, поэтому порядок ветвей
        // из экспорта EPlaner остаётся слева направо.
        const layer = layers.get(rank).sort((a, b) => nodeOrder.get(a.id) - nodeOrder.get(b.id));
        const widths = layer.map(node => Number.isFinite(Number(node.width)) && Number(node.width) > 0
            ? Number(node.width)
            : 200);
        const heights = layer.map(node => Number.isFinite(Number(node.height)) && Number(node.height) > 0
            ? Number(node.height)
            : 80);
        const totalWidth = widths.reduce((sum, width) => sum + width, 0)
            + Math.max(0, layer.length - 1) * columnGap;
        let x = centerX - totalWidth / 2;

        layer.forEach((node, index) => {
            positioned.set(node.id, {
                ...node,
                position: { x: Math.round(x), y: Math.round(y) }
            });
            x += widths[index] + columnGap;
        });

        y += Math.max(...heights) + rowGap;
    }

    return {
        nodes: nodes.map(node => positioned.get(node.id) || node),
        edges
    };
}

function convertAlgorithmToCanvas(algorithm, graphId, graphTitle, nestedGraphs, depth = 0) {
    if (!isRecord(algorithm) || !Array.isArray(algorithm.steps)) {
        throw new ImportFormatError(`В графе "${graphTitle}" отсутствует algorithm.steps.`, 'ERR_INVALID_ALGORITHM');
    }
    if (depth > 32) {
        throw new ImportFormatError('Превышена максимальная глубина вложенности (32 уровня).', 'ERR_IMPORT_DEPTH_LIMIT');
    }
    if (algorithm.steps.length > 5000) {
        throw new ImportFormatError(`В графе "${graphTitle}" слишком много элементов.`, 'ERR_IMPORT_LIMIT');
    }

    const steps = algorithm.steps;
    const stepByExportId = new Map();
    const internalIdByExportId = new Map();
    const internalIds = new Set();

    for (const [index, step] of steps.entries()) {
        if (!isRecord(step) || typeof step.id !== 'string' || !step.id.trim()) {
            throw new ImportFormatError(`У элемента №${index + 1} в графе "${graphTitle}" отсутствует ID.`, 'ERR_INVALID_ELEMENT_ID');
        }
        if (stepByExportId.has(step.id)) {
            throw new ImportFormatError(`В графе "${graphTitle}" повторяется ID "${step.id}".`, 'ERR_DUPLICATE_ELEMENT_ID');
        }
        if (!TYPE_MAP[step.type]) {
            throw new ImportFormatError(`Элемент "${step.id}" имеет неподдерживаемый тип "${step.type}".`, 'ERR_UNKNOWN_ELEMENT_TYPE');
        }

        // Для вложенной операции ключ дочернего графа — внутренний ID узла
        // операции в редакторе. Он может отличаться от внешнего ID экспорта.
        const internalId = step.type === 'NESTED_OPERATION'
            ? cleanName(step.subGraph?.id || step.referenceSubGraphId, step.id)
            : step.id;
        if (internalIds.has(internalId)) {
            throw new ImportFormatError(`В графе "${graphTitle}" после нормализации повторяется внутренний ID "${internalId}".`, 'ERR_DUPLICATE_INTERNAL_ID');
        }

        internalIds.add(internalId);
        stepByExportId.set(step.id, step);
        internalIdByExportId.set(step.id, internalId);
    }

    const requireReference = (reference, sourceId, fieldName) => {
        if (typeof reference !== 'string' || !reference.trim()) {
            throw new ImportFormatError(`У элемента "${sourceId}" некорректная ссылка ${fieldName}.`, 'ERR_INVALID_REFERENCE');
        }
        if (!stepByExportId.has(reference)) {
            throw new ImportFormatError(`Элемент "${sourceId}" ссылается на отсутствующий ID "${reference}" (${fieldName}).`, 'ERR_REFERENCE_NOT_FOUND');
        }
    };

    const nodes = steps.map((step, index) => {
        const nodeId = internalIdByExportId.get(step.id);
        // Координаты восстанавливаются по топологии после построения связей: экспорт
        // EPlaner не содержит координат редактора.
        const position = { x: 0, y: 0 };
        const sequenceOrder = Number.isFinite(Number(step.sequenceOrder)) && Number(step.sequenceOrder) > 0
            ? Number(step.sequenceOrder)
            : index + 1;

        if (step.type === 'STEP') {
            const config = isRecord(step.config) ? step.config : {};
            const data = {
                title: cleanName(step.name, step.id),
                stepNumber: sequenceOrder,
                exportId: step.id
            };
            if (typeof config.action === 'string' && config.action.trim()) data.actionType = config.action;
            if (Array.isArray(config.variables)) {
                data.variables = config.variables.filter(item => typeof item === 'string');
            }
            return {
                id: nodeId,
                type: 'technologicalStep',
                position,
                width: 200,
                height: 80,
                data
            };
        }

        if (step.type === 'TRANSITION') {
            const rules = isRecord(step.rules) ? step.rules : {};
            const data = {
                condition: typeof rules.expression === 'string' ? rules.expression : '',
                exportId: step.id
            };
            if (rules.maxWaitTimeSeconds !== undefined && rules.maxWaitTimeSeconds !== null) {
                const timeout = Number(rules.maxWaitTimeSeconds);
                if (Number.isFinite(timeout) && timeout >= 0) data.timeout = timeout;
            }
            return {
                id: nodeId,
                type: 'logicalTransition',
                position,
                width: 200,
                height: 40,
                data
            };
        }

        if (step.type === 'NESTED_OPERATION') {
            if (!isRecord(step.subGraph) || !isRecord(step.subGraph.algorithm)) {
                throw new ImportFormatError(
                    `У вложенной операции "${step.name || step.id}" нет встроенного subGraph. Экспорт без данных дочернего графа нельзя импортировать без потери содержимого.`,
                    'ERR_MISSING_SUBGRAPH_PAYLOAD'
                );
            }
            const childGraphId = nodeId;
            const childTitle = cleanName(step.subGraph.title, cleanName(step.name, 'Вложенная операция'));
            const childCanvasData = convertAlgorithmToCanvas(
                step.subGraph.algorithm,
                childGraphId,
                childTitle,
                nestedGraphs,
                depth + 1
            );
            nestedGraphs.push({
                graph_id: childGraphId,
                parent_id: graphId,
                operation_id: nodeId,
                title: childTitle,
                raw_canvas_data: childCanvasData
            });

            return {
                id: nodeId,
                type: 'nestedOperation',
                position,
                width: 220,
                height: 90,
                data: {
                    title: cleanName(step.name, step.id),
                    hasChildren: true,
                    subGraphId: childGraphId,
                    exportId: step.id
                }
            };
        }

        const mode = step.type === 'BRANCH_SPLIT' ? 'split' : 'merge';
        const references = mode === 'split' ? step.branches : step.sourceElementIds;
        if (!Array.isArray(references) || references.length < 2 || references.length > 8) {
            throw new ImportFormatError(
                `Шина "${step.id}" должна содержать от 2 до 8 ссылок на ветви.`,
                'ERR_INVALID_BRANCH_REFERENCES'
            );
        }
        if (new Set(references).size !== references.length) {
            throw new ImportFormatError(`В шине "${step.id}" повторяются ссылки на одну и ту же ветвь.`, 'ERR_DUPLICATE_BRANCH_REFERENCE');
        }
        references.forEach(reference => requireReference(reference, step.id, mode === 'split' ? 'branches' : 'sourceElementIds'));

        return {
            id: nodeId,
            type: 'branchBus',
            position,
            width: 260,
            height: 40,
            data: {
                mode,
                branchCount: references.length,
                branchType: normalizeBranchType(step.branchType),
                exportId: step.id
            }
        };
    });

    const mergeSources = new Map();
    for (const step of steps) {
        if (step.type === 'BRANCH_MERGE') {
            step.sourceElementIds.forEach((sourceId, index) => {
                mergeSources.set(`${sourceId}::${step.id}`, index + 1);
            });
        }
    }

    const edges = [];
    const edgeKeys = new Set();
    const addImportedEdge = (source, target, sourceHandle = 'out', targetHandle = 'in') => {
        // Разные порты между одной парой узлов — разные логические связи.
        const key = `${source}::${target}::${sourceHandle}::${targetHandle}`;
        if (edgeKeys.has(key)) return;
        edgeKeys.add(key);
        edges.push({
            id: `import_edge_${edges.length + 1}`,
            source,
            target,
            sourceHandle,
            targetHandle,
            type: 'smoothstep'
        });
    };

    for (const step of steps) {
        if (step.type === 'BRANCH_SPLIT') {
            step.branches.forEach((targetId, index) => {
                requireReference(targetId, step.id, 'branches');
                addImportedEdge(
                    internalIdByExportId.get(step.id),
                    internalIdByExportId.get(targetId),
                    `out-${index + 1}`,
                    'in'
                );
            });
            continue;
        }

        if (step.nextElementId !== undefined && step.nextElementId !== null && step.nextElementId !== '') {
            requireReference(step.nextElementId, step.id, 'nextElementId');
            const target = stepByExportId.get(step.nextElementId);
            const mergeIndex = target?.type === 'BRANCH_MERGE'
                ? mergeSources.get(`${step.id}::${target.id}`)
                : undefined;
            addImportedEdge(
                internalIdByExportId.get(step.id),
                internalIdByExportId.get(step.nextElementId),
                'out',
                mergeIndex ? `in-${mergeIndex}` : 'in'
            );
        }
    }

    // Некоторые совместимые файлы EPlaner перечисляют входы только в BRANCH_MERGE.
    // Добавляем недостающие связи из sourceElementIds без повторов nextElementId.
    for (const step of steps) {
        if (step.type !== 'BRANCH_MERGE') continue;
        step.sourceElementIds.forEach((sourceId, index) => {
            requireReference(sourceId, step.id, 'sourceElementIds');
            addImportedEdge(
                internalIdByExportId.get(sourceId),
                internalIdByExportId.get(step.id),
                'out',
                `in-${index + 1}`
            );
        });
    }

    const laidOutCanvas = layoutCanvasTopDown(nodes, edges);
    return normalizeCanvasData(laidOutCanvas, graphTitle);
}

function validateNestedCanvasRows(rootCanvasData, nestedGraphs) {
    if (nestedGraphs.length > 500) {
        throw new ImportFormatError('В документе слишком много вложенных схем (максимум 500).', 'ERR_IMPORT_LIMIT');
    }

    const graphById = new Map();
    for (const graph of nestedGraphs) {
        if (graph.graph_id === 'root' || !graph.graph_id.trim()) {
            throw new ImportFormatError('ID вложенного графа не может быть пустым или равным "root".', 'ERR_INVALID_NESTED_GRAPH_ID');
        }
        if (!graph.parent_id || !graph.operation_id) {
            throw new ImportFormatError(`Для вложенного графа "${graph.graph_id}" не заданы parent_id или operation_id.`, 'ERR_INVALID_NESTED_GRAPH');
        }
        if (graphById.has(graph.graph_id)) {
            throw new ImportFormatError(`Повторяется ID вложенного графа "${graph.graph_id}".`, 'ERR_DUPLICATE_NESTED_GRAPH');
        }
        graphById.set(graph.graph_id, graph);
    }
    const graphNodes = new Map([['root', rootCanvasData]]);
    for (const graph of nestedGraphs) graphNodes.set(graph.graph_id, graph.raw_canvas_data);

    // Каждый дочерний граф должен находиться по ID родительской операции.
    for (const graph of nestedGraphs) {
        if (graph.graph_id !== graph.operation_id) {
            throw new ImportFormatError(`ID вложенного графа "${graph.graph_id}" должен совпадать с ID блока операции "${graph.operation_id}".`, 'ERR_NESTED_GRAPH_ID_MISMATCH');
        }
        const parentCanvas = graphNodes.get(graph.parent_id);
        if (!parentCanvas) {
            throw new ImportFormatError(`Для вложенного графа "${graph.graph_id}" не найден родительский граф "${graph.parent_id}".`, 'ERR_NESTED_GRAPH_PARENT_NOT_FOUND');
        }
        const parentOperation = parentCanvas.nodes.find(node =>
            node.id === graph.operation_id && node.type === 'nestedOperation'
        );
        if (!parentOperation) {
            throw new ImportFormatError(`В родительском графе "${graph.parent_id}" не найдена операция "${graph.operation_id}".`, 'ERR_NESTED_GRAPH_OPERATION_NOT_FOUND');
        }
    }

    // Проверяем цепочки родителей до сохранения данных.
    for (const graph of nestedGraphs) {
        const visited = new Set();
        let current = graph;
        let depth = 0;
        while (current) {
            depth += 1;
            if (depth > 32) {
                throw new ImportFormatError('Превышена максимальная глубина вложенности (32 уровня).', 'ERR_IMPORT_DEPTH_LIMIT');
            }
            if (visited.has(current.graph_id)) {
                throw new ImportFormatError(`Обнаружен цикл во вложенности графов около "${current.graph_id}".`, 'ERR_NESTED_GRAPH_CYCLE');
            }
            visited.add(current.graph_id);
            current = current.parent_id === 'root' ? null : graphById.get(current.parent_id);
        }
    }

    for (const [graphId, canvas] of graphNodes) {
        for (const node of canvas.nodes.filter(item => item.type === 'nestedOperation')) {
            if (!graphById.has(node.id)) {
                throw new ImportFormatError(`Для операции "${node.data.title || node.id}" отсутствует дочерняя схема.`, 'ERR_MISSING_SUBGRAPH_PAYLOAD');
            }
            const child = graphById.get(node.id);
            if (child.parent_id !== graphId) {
                throw new ImportFormatError(`Дочерняя схема операции "${node.id}" привязана к неверному родительскому графу.`, 'ERR_SUBGRAPH_PARENT_MISMATCH');
            }
        }
    }
}

function importEplanerDocument(input, fileName = '') {
    const document = parseDocument(input);
    const sourceFileName = typeof fileName === 'string' ? fileName : '';
    const fallbackName = cleanName(sourceFileName.replace(/\.json$/i, ''), 'Импортированная схема');

    // Также поддерживается внутренний JSON React Flow для резервного копирования и миграции.
    const rawCanvasCandidate = document.raw_canvas_data !== undefined
        ? parseCanvasPayload(document.raw_canvas_data, 'главной схеме')
        : null;
    const rawCanvas = isRecord(rawCanvasCandidate)
        ? rawCanvasCandidate
        : (Array.isArray(document.nodes) && Array.isArray(document.edges)
            ? document
            : null);

    if (rawCanvas) {
        const name = cleanName(
            document.name || document.procedureName || document.procedureCode || document.procedure?.name,
            fallbackName
        );
        const rootCanvasData = normalizeCanvasData(rawCanvas, 'главной схеме');
        const nestedInput = Array.isArray(document.nestedGraphs)
            ? document.nestedGraphs
            : Array.isArray(document.nested_graphs)
                ? document.nested_graphs
                : [];
        const nestedGraphs = nestedInput.map((graph, index) => {
            if (!isRecord(graph) || typeof graph.graph_id !== 'string' || typeof graph.parent_id !== 'string') {
                throw new ImportFormatError(`Некорректная запись вложенной схемы №${index + 1}.`, 'ERR_INVALID_NESTED_GRAPH');
            }
            return {
                graph_id: graph.graph_id,
                parent_id: graph.parent_id,
                operation_id: typeof graph.operation_id === 'string' ? graph.operation_id : graph.graph_id,
                title: cleanName(graph.title, 'Вложенная операция'),
                raw_canvas_data: normalizeCanvasData(graph.raw_canvas_data, `вложенной схеме "${graph.graph_id}"`)
            };
        });
        validateNestedCanvasRows(rootCanvasData, nestedGraphs);
        return { name, rootCanvasData, nestedGraphs };
    }

    if (!isRecord(document.algorithm) || !Array.isArray(document.algorithm.steps)) {
        throw new ImportFormatError('Неизвестный формат файла. Ожидается JSON экспорта EPlaner с algorithm.steps или схема React Flow с nodes/edges.');
    }

    const name = cleanName(
        document.procedureCode || document.name || document.procedureName,
        fallbackName
    );
    const nestedGraphs = [];
    const rootCanvasData = convertAlgorithmToCanvas(
        document.algorithm,
        'root',
        'Главная схема',
        nestedGraphs
    );
    validateNestedCanvasRows(rootCanvasData, nestedGraphs);

    // Экспорт EPlaner должен содержать полный граф, пригодный для экспорта.
    // Повторно запускаем тот же доменный валидатор, что и при экспорте, чтобы
    // до записи в SQLite отклонить повреждённые связи, несвязанные узлы,
    // некорректные шины и неподдерживаемые циклы.
    try {
        validateAndConvert(rootCanvasData, name, {
            graphId: 'root',
            nestedGraphs
        });
    } catch (error) {
        const validationMessages = Array.isArray(error?.validationErrors)
            ? error.validationErrors.map(item => item.message).filter(Boolean)
            : [];
        const detail = validationMessages.length > 0
            ? [...new Set(validationMessages)].join('\n')
            : (error instanceof Error ? error.message : 'неизвестная ошибка проверки');
        throw new ImportFormatError(
            `Импортируемая схема не прошла проверку EPlaner:\n${detail}`,
            'ERR_INVALID_GRAPH'
        );
    }

    return { name, rootCanvasData, nestedGraphs };
}

module.exports = {
    ImportFormatError,
    importEplanerDocument,
    normalizeCanvasData,
    layoutCanvasTopDown
};
