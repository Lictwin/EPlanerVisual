import { create } from 'zustand';
import {
    addEdge as addReactFlowEdge,
    applyNodeChanges,
    applyEdgeChanges
} from '@xyflow/react';

import type {
    Node,
    Edge,
    NodeChange,
    EdgeChange
} from '@xyflow/react';

const API_URL = 'http://localhost:3000/api/procedures';
const HISTORY_LIMIT = 100;

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

type GraphSnapshot = {
    graphId: string;
    nodes: Node[];
    edges: Edge[];
};

type GraphDataSnapshot = {
    nodes: Node[];
    edges: Edge[];
};

type GraphHistoryEntry = {
    past: GraphDataSnapshot[];
    future: GraphDataSnapshot[];
};

type LinkCommentOptions = {
    /** False is used for the automatically generated visual link. */
    recordHistory?: boolean;
};

type Store = {
    nodes: Node[];
    edges: Edge[];
    currentGraphId: string;
    breadcrumbs: { id: string; title: string }[];
    /** Parent graph snapshots used only for nested-graph navigation. */
    graphHistory: GraphSnapshot[];

    /** Undo/redo history, kept separately for every procedure and graph. */
    historyByGraph: Record<string, GraphHistoryEntry>;
    canUndo: boolean;
    canRedo: boolean;

    activeProcedureId: number | null;
    activeProcedureName: string;

    saveStatus: SaveStatus;
    saveError: string | null;

    onNodesChange: (c: NodeChange[]) => void;
    onEdgesChange: (c: EdgeChange[]) => void;
    addNode: (n: Node) => void;
    addEdge: (e: Edge) => void;
    applyLayout: (nodes: Node[]) => void;
    updateNodeData: (id: string, patch: Record<string, unknown>) => void;
    updateNodeSize: (id: string, width: number, height: number) => void;
    linkComment: (commentId: string, targetId: string, options?: LinkCommentOptions) => void;

    undo: () => void;
    redo: () => void;

    enterNestedGraph: (operationId: string, title: string) => Promise<void>;
    goBack: () => Promise<void>;
    navigateToGraph: (index: number) => Promise<void>;

    loadProcedure: (id: number) => Promise<void>;
    startProcedure: (id: number, name: string) => void;
};

/**
 * Node and edge data in this editor is JSON-like. Deep-copying it prevents
 * later React Flow updates from mutating a snapshot stored in undo history.
 */
function cloneValue<T>(value: T): T {
    if (Array.isArray(value)) {
        return value.map(item => cloneValue(item)) as T;
    }

    if (value && typeof value === 'object') {
        const copy: Record<string, unknown> = {};
        Object.entries(value as Record<string, unknown>).forEach(([key, item]) => {
            copy[key] = cloneValue(item);
        });
        return copy as T;
    }

    return value;
}

/**
 * UI-only React Flow flags are deliberately omitted from snapshots:
 * selecting a node must not create an undo step, and restored nodes should
 * not unexpectedly return selected or in the middle of a drag.
 */
function createGraphSnapshot(nodes: Node[], edges: Edge[]): GraphDataSnapshot {
    const snapshotNodes = nodes.map(node => {
        const copy = {
            ...node,
            position: { ...node.position },
            data: cloneValue(node.data),
            style: node.style ? cloneValue(node.style) : undefined
        } as Node & Record<string, unknown>;

        delete copy.selected;
        delete copy.dragging;
        delete copy.resizing;
        delete copy.measured;

        return copy as Node;
    });

    const snapshotEdges = edges.map(edge => {
        const copy = {
            ...edge,
            data: edge.data ? cloneValue(edge.data) : undefined,
            style: edge.style ? cloneValue(edge.style) : undefined
        } as Edge & Record<string, unknown>;

        delete copy.selected;

        return copy as Edge;
    });

    return { nodes: snapshotNodes, edges: snapshotEdges };
}

function areSnapshotsEqual(a: GraphDataSnapshot, b: GraphDataSnapshot): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

function makeHistoryKey(procedureId: number | null, graphId: string): string {
    return `${procedureId ?? 'draft'}::${graphId}`;
}

function getHistoryFlags(
    historyByGraph: Record<string, GraphHistoryEntry>,
    procedureId: number | null,
    graphId: string
): Pick<Store, 'canUndo' | 'canRedo'> {
    const entry = historyByGraph[makeHistoryKey(procedureId, graphId)];

    return {
        canUndo: Boolean(entry?.past.length),
        canRedo: Boolean(entry?.future.length)
    };
}

export const useEditorStore = create<Store>((set, get) => {
    let saveTimer: ReturnType<typeof setTimeout> | null = null;
    let procedureVersion = 0;
    let navigationVersion = 0;

    // A group of synchronous node/edge changes (for example deleting a node
    // and its connected edges) becomes one undo entry.
    const pendingHistory = new Map<string, {
        before: GraphDataSnapshot;
        after: GraphDataSnapshot;
    }>();
    const scheduledHistoryFlushes = new Set<string>();

    // React Flow emits many position changes while dragging. Keep the state
    // from before the drag and commit exactly one history entry on drag end.
    const dragStartByGraph = new Map<string, GraphDataSnapshot>();

    const cancelScheduledSave = () => {
        if (saveTimer) {
            clearTimeout(saveTimer);
            saveTimer = null;
        }
    };

    const clearPendingHistory = () => {
        pendingHistory.clear();
        scheduledHistoryFlushes.clear();
        dragStartByGraph.clear();
    };

    const currentHistoryKey = () => {
        const state = get();
        return makeHistoryKey(state.activeProcedureId, state.currentGraphId);
    };

    const commitHistory = (
        historyKey: string,
        before: GraphDataSnapshot,
        after: GraphDataSnapshot
    ) => {
        if (areSnapshotsEqual(before, after)) return;

        const state = get();
        const previousEntry = state.historyByGraph[historyKey] ?? {
            past: [],
            future: []
        };
        const nextHistoryByGraph = {
            ...state.historyByGraph,
            [historyKey]: {
                past: [...previousEntry.past, createGraphSnapshot(before.nodes, before.edges)]
                    .slice(-HISTORY_LIMIT),
                // A new change after undo creates a new branch and clears redo.
                future: []
            }
        };

        if (currentHistoryKey() === historyKey) {
            set({
                historyByGraph: nextHistoryByGraph,
                canUndo: true,
                canRedo: false
            });
        } else {
            set({ historyByGraph: nextHistoryByGraph });
        }
    };

    const queueHistoryCommit = (
        historyKey: string,
        before: GraphDataSnapshot,
        after: GraphDataSnapshot
    ) => {
        const pending = pendingHistory.get(historyKey);

        if (pending) {
            // Keep the first state as the undo target and the latest state
            // as the redo target for all changes in this event-loop turn.
            pending.after = createGraphSnapshot(after.nodes, after.edges);
        } else {
            pendingHistory.set(historyKey, {
                before: createGraphSnapshot(before.nodes, before.edges),
                after: createGraphSnapshot(after.nodes, after.edges)
            });
        }

        if (scheduledHistoryFlushes.has(historyKey)) return;

        scheduledHistoryFlushes.add(historyKey);
        queueMicrotask(() => {
            scheduledHistoryFlushes.delete(historyKey);
            const mutation = pendingHistory.get(historyKey);
            pendingHistory.delete(historyKey);

            if (mutation) {
                commitHistory(historyKey, mutation.before, mutation.after);
            }
        });
    };

    // Persist the currently active root or nested graph.
    const saveCurrentGraph = async () => {
        const state = get();
        const procedureId = state.activeProcedureId;
        const version = procedureVersion;

        if (!procedureId) {
            throw new Error('Сначала сохраните основную схему');
        }

        const rawCanvasData = {
            nodes: state.nodes,
            edges: state.edges
        };

        if (get().activeProcedureId === procedureId && version === procedureVersion) {
            set({ saveStatus: 'saving', saveError: null });
        }

        try {
            if (state.currentGraphId === 'root') {
                const response = await fetch(`${API_URL}/${procedureId}`, {
                    method: 'PUT',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        name: state.activeProcedureName,
                        raw_canvas_data: rawCanvasData
                    })
                });

                const result = await response.json();

                if (!response.ok) {
                    throw new Error(result.error || 'Ошибка сохранения схемы');
                }
            } else {
                const currentIndex = state.breadcrumbs.length - 1;
                const parentId = state.breadcrumbs[currentIndex - 1]?.id;
                const currentTitle = state.breadcrumbs[currentIndex]?.title;

                if (!parentId || !currentTitle) {
                    throw new Error('Не удалось определить родительскую операцию');
                }

                const response = await fetch(
                    `${API_URL}/${procedureId}/graphs/${encodeURIComponent(state.currentGraphId)}`,
                    {
                        method: 'PUT',
                        headers: {
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            parent_id: parentId,
                            operation_id: state.currentGraphId,
                            title: currentTitle,
                            raw_canvas_data: rawCanvasData
                        })
                    }
                );

                const result = await response.json();

                if (!response.ok) {
                    throw new Error(result.error || 'Ошибка сохранения вложенной схемы');
                }
            }

            if (get().activeProcedureId === procedureId && version === procedureVersion) {
                set({ saveStatus: 'saved', saveError: null });
            }
        } catch (error) {
            if (get().activeProcedureId === procedureId && version === procedureVersion) {
                set({
                    saveStatus: 'error',
                    saveError: error instanceof Error
                        ? error.message
                        : 'Не удалось сохранить схему'
                });
            }

            throw error;
        }
    };

    const scheduleSave = () => {
        cancelScheduledSave();

        saveTimer = setTimeout(() => {
            saveTimer = null;
            void saveCurrentGraph().catch(error => {
                console.error('Ошибка автосохранения:', error);
            });
        }, 3000);
    };

    return {
        nodes: [],
        edges: [],
        currentGraphId: 'root',

        breadcrumbs: [
            { id: 'root', title: 'Главная схема' }
        ],

        graphHistory: [],
        historyByGraph: {},
        canUndo: false,
        canRedo: false,

        activeProcedureId: null,
        activeProcedureName: '',

        saveStatus: 'idle',
        saveError: null,

        onNodesChange: (changes) => {
            if (changes.length === 0) return;

            const state = get();
            const historyKey = makeHistoryKey(state.activeProcedureId, state.currentGraphId);
            const positionChanges = changes.filter(change => change.type === 'position');
            const dragStarted = positionChanges.some(change => change.dragging === true);
            const dragEnded = positionChanges.some(change => change.dragging === false);
            const alreadyDragging = dragStartByGraph.has(historyKey);

            // While dragging, clone the graph only once at drag start. Doing a
            // deep copy on every pointer-move frame would waste time and hurt FPS.
            const before = dragStarted && alreadyDragging
                ? null
                : createGraphSnapshot(state.nodes, state.edges);

            const nextNodes = applyNodeChanges(changes, state.nodes);
            set({ nodes: nextNodes });

            if (dragStarted) {
                if (!alreadyDragging && before) {
                    dragStartByGraph.set(historyKey, before);
                }
                // Intermediate positions are not separate undo entries or saves.
                return;
            }

            const hasPendingDrag = dragStartByGraph.has(historyKey);
            if (dragEnded || hasPendingDrag) {
                const dragStart = dragStartByGraph.get(historyKey) ?? before;
                dragStartByGraph.delete(historyKey);

                if (dragStart) {
                    const after = createGraphSnapshot(nextNodes, state.edges);
                    queueHistoryCommit(historyKey, dragStart, after);
                    scheduleSave();
                }
                return;
            }

            // Selection and measured dimensions are React Flow UI state,
            // not logical edits to the user's procedure.
            const hasLogicalChange = changes.some(
                change => change.type !== 'select' && change.type !== 'dimensions'
            );

            if (!hasLogicalChange) return;

            const mutationStart = before ?? createGraphSnapshot(state.nodes, state.edges);
            const after = createGraphSnapshot(nextNodes, state.edges);
            queueHistoryCommit(historyKey, mutationStart, after);
            scheduleSave();
        },

        onEdgesChange: (changes) => {
            if (changes.length === 0) return;

            const state = get();
            const historyKey = makeHistoryKey(state.activeProcedureId, state.currentGraphId);
            const before = createGraphSnapshot(state.nodes, state.edges);
            const nextEdges = applyEdgeChanges(changes, state.edges);
            set({ edges: nextEdges });

            const hasLogicalChange = changes.some(change => change.type !== 'select');
            if (!hasLogicalChange) return;

            const after = createGraphSnapshot(state.nodes, nextEdges);
            queueHistoryCommit(historyKey, before, after);
            scheduleSave();
        },

        addNode: (node) => {
            const state = get();
            const historyKey = makeHistoryKey(state.activeProcedureId, state.currentGraphId);
            const before = createGraphSnapshot(state.nodes, state.edges);
            const nodes = [...state.nodes, node];

            set({ nodes });
            queueHistoryCommit(historyKey, before, createGraphSnapshot(nodes, state.edges));
            scheduleSave();
        },

        addEdge: (edge) => {
            const state = get();
            const historyKey = makeHistoryKey(state.activeProcedureId, state.currentGraphId);
            const before = createGraphSnapshot(state.nodes, state.edges);
            const edges = addReactFlowEdge(edge, state.edges);

            set({ edges });

            const isCommentLink = state.nodes.some(
                node => node.type === 'comment' &&
                    (node.id === edge.source || node.id === edge.target)
            );

            if (!isCommentLink) {
                queueHistoryCommit(historyKey, before, createGraphSnapshot(state.nodes, edges));
            }

            scheduleSave();
        },

        applyLayout: (nodes) => {
            const state = get();
            const historyKey = makeHistoryKey(state.activeProcedureId, state.currentGraphId);
            const before = createGraphSnapshot(state.nodes, state.edges);
            set({ nodes });
            queueHistoryCommit(historyKey, before, createGraphSnapshot(nodes, state.edges));
            scheduleSave();
        },

        updateNodeData: (id, patch) => {
            const state = get();
            const historyKey = makeHistoryKey(state.activeProcedureId, state.currentGraphId);
            const before = createGraphSnapshot(state.nodes, state.edges);
            const nodes = state.nodes.map(node =>
                node.id === id
                    ? {
                        ...node,
                        data: { ...node.data, ...patch }
                    }
                    : node
            );

            set({ nodes });
            queueHistoryCommit(historyKey, before, createGraphSnapshot(nodes, state.edges));
            scheduleSave();
        },

        updateNodeSize: (id, width, height) => {
            const state = get();
            const historyKey = makeHistoryKey(state.activeProcedureId, state.currentGraphId);
            const before = createGraphSnapshot(state.nodes, state.edges);
            const nodes = state.nodes.map(node =>
                node.id === id
                    ? { ...node, width, height }
                    : node
            );

            set({ nodes });
            queueHistoryCommit(historyKey, before, createGraphSnapshot(nodes, state.edges));
            scheduleSave();
        },

        linkComment: (commentId, targetId, options = {}) => {
            const state = get();
            const edgeId = `comment_edge_${commentId}`;
            const existingEdge = state.edges.find(edge => edge.id === edgeId);

            if (existingEdge?.target === targetId) return;

            const historyKey = makeHistoryKey(state.activeProcedureId, state.currentGraphId);
            const before = createGraphSnapshot(state.nodes, state.edges);
            const edges: Edge[] = [
                ...state.edges.filter(edge => edge.id !== edgeId),
                {
                    id: edgeId,
                    source: commentId,
                    sourceHandle: 'out',
                    target: targetId,
                    targetHandle: 'in',
                    type: 'smoothstep',
                    zIndex: -1,
                    style: {
                        strokeDasharray: '4,5',
                        stroke: '#555'
                    },
                    animated: false
                }
            ];

            set({ edges });

            if (options.recordHistory !== false) {
                queueHistoryCommit(historyKey, before, createGraphSnapshot(state.nodes, edges));
            }

            scheduleSave();
        },

        undo: () => {
            const state = get();
            const historyKey = makeHistoryKey(state.activeProcedureId, state.currentGraphId);
            const entry = state.historyByGraph[historyKey];

            if (!entry || entry.past.length === 0) return;

            const previous = entry.past[entry.past.length - 1];
            const current = createGraphSnapshot(state.nodes, state.edges);
            const nextEntry: GraphHistoryEntry = {
                past: entry.past.slice(0, -1),
                future: [...entry.future, current].slice(-HISTORY_LIMIT)
            };
            const historyByGraph = {
                ...state.historyByGraph,
                [historyKey]: nextEntry
            };
            const restored = createGraphSnapshot(previous.nodes, previous.edges);

            set({
                nodes: restored.nodes,
                edges: restored.edges,
                historyByGraph,
                ...getHistoryFlags(historyByGraph, state.activeProcedureId, state.currentGraphId),
                saveStatus: 'idle',
                saveError: null
            });

            scheduleSave();
        },

        redo: () => {
            const state = get();
            const historyKey = makeHistoryKey(state.activeProcedureId, state.currentGraphId);
            const entry = state.historyByGraph[historyKey];

            if (!entry || entry.future.length === 0) return;

            const next = entry.future[entry.future.length - 1];
            const current = createGraphSnapshot(state.nodes, state.edges);
            const nextEntry: GraphHistoryEntry = {
                past: [...entry.past, current].slice(-HISTORY_LIMIT),
                future: entry.future.slice(0, -1)
            };
            const historyByGraph = {
                ...state.historyByGraph,
                [historyKey]: nextEntry
            };
            const restored = createGraphSnapshot(next.nodes, next.edges);

            set({
                nodes: restored.nodes,
                edges: restored.edges,
                historyByGraph,
                ...getHistoryFlags(historyByGraph, state.activeProcedureId, state.currentGraphId),
                saveStatus: 'idle',
                saveError: null
            });

            scheduleSave();
        },

        // Enter a nested operation.
        enterNestedGraph: async (operationId, title) => {
            cancelScheduledSave();

            const version = procedureVersion;
            const navVersion = ++navigationVersion;

            // Save the graph being left before loading its child.
            try {
                await saveCurrentGraph();
            } catch {
                return;
            }

            if (
                version !== procedureVersion ||
                navVersion !== navigationVersion
            ) {
                return;
            }

            const procedureId = get().activeProcedureId;
            if (!procedureId) return;

            let nodes: Node[] = [];
            let edges: Edge[] = [];

            const response = await fetch(
                `${API_URL}/${procedureId}/graphs/${encodeURIComponent(operationId)}`
            );

            if (response.ok) {
                const result = await response.json();
                nodes = result.raw_canvas_data?.nodes ?? [];
                edges = result.raw_canvas_data?.edges ?? [];
            } else if (response.status !== 404) {
                const result = await response.json();
                set({
                    saveStatus: 'error',
                    saveError: result.error || 'Не удалось загрузить вложенную схему'
                });
                return;
            }

            if (
                version !== procedureVersion ||
                navVersion !== navigationVersion
            ) {
                return;
            }

            const current = get();
            const nextGraphHistory = [
                ...current.graphHistory,
                {
                    graphId: current.currentGraphId,
                    nodes: current.nodes,
                    edges: current.edges
                }
            ];

            set({
                nodes,
                edges,
                currentGraphId: operationId,
                graphHistory: nextGraphHistory,
                breadcrumbs: [
                    ...current.breadcrumbs,
                    { id: operationId, title }
                ],
                ...getHistoryFlags(current.historyByGraph, procedureId, operationId),
                saveStatus: 'idle',
                saveError: null
            });
        },

        // Return to the parent graph.
        goBack: async () => {
            const state = get();
            if (state.breadcrumbs.length <= 1) return;

            cancelScheduledSave();

            const version = procedureVersion;
            const navVersion = ++navigationVersion;

            try {
                await saveCurrentGraph();
            } catch {
                return;
            }

            if (
                version !== procedureVersion ||
                navVersion !== navigationVersion
            ) {
                return;
            }

            const current = get();
            const previousGraph = current.graphHistory[current.graphHistory.length - 1];
            if (!previousGraph) return;

            set({
                nodes: previousGraph.nodes,
                edges: previousGraph.edges,
                currentGraphId: previousGraph.graphId,
                graphHistory: current.graphHistory.slice(0, -1),
                breadcrumbs: current.breadcrumbs.slice(0, -1),
                ...getHistoryFlags(
                    current.historyByGraph,
                    current.activeProcedureId,
                    previousGraph.graphId
                ),
                saveStatus: 'saved',
                saveError: null
            });
        },

        // Navigate to a selected ancestor using the breadcrumbs.
        navigateToGraph: async (index) => {
            const state = get();

            if (
                index < 0 ||
                index >= state.breadcrumbs.length - 1
            ) {
                return;
            }

            cancelScheduledSave();

            const version = procedureVersion;
            const navVersion = ++navigationVersion;

            try {
                await saveCurrentGraph();
            } catch {
                return;
            }

            if (
                version !== procedureVersion ||
                navVersion !== navigationVersion
            ) {
                return;
            }

            const current = get();
            const targetGraph = current.graphHistory[index];
            if (!targetGraph) return;

            set({
                nodes: targetGraph.nodes,
                edges: targetGraph.edges,
                currentGraphId: targetGraph.graphId,
                graphHistory: current.graphHistory.slice(0, index),
                breadcrumbs: current.breadcrumbs.slice(0, index + 1),
                ...getHistoryFlags(
                    current.historyByGraph,
                    current.activeProcedureId,
                    targetGraph.graphId
                ),
                saveStatus: 'saved',
                saveError: null
            });
        },

        startProcedure: (id, name) => {
            cancelScheduledSave();
            clearPendingHistory();
            procedureVersion++;
            navigationVersion++;

            set({
                nodes: [],
                edges: [],
                currentGraphId: 'root',
                breadcrumbs: [
                    { id: 'root', title: 'Главная схема' }
                ],
                graphHistory: [],
                historyByGraph: {},
                canUndo: false,
                canRedo: false,
                activeProcedureId: id,
                activeProcedureName: name,
                saveStatus: 'idle',
                saveError: null
            });
        },

        loadProcedure: async (id) => {
            cancelScheduledSave();
            clearPendingHistory();
            procedureVersion++;
            navigationVersion++;

            const version = procedureVersion;
            const response = await fetch(`${API_URL}/${id}`);
            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.error || 'Не удалось открыть схему');
            }

            if (version !== procedureVersion) return;

            set({
                nodes: result.raw_canvas_data?.nodes ?? [],
                edges: result.raw_canvas_data?.edges ?? [],
                currentGraphId: 'root',
                breadcrumbs: [
                    { id: 'root', title: 'Главная схема' }
                ],
                graphHistory: [],
                historyByGraph: {},
                canUndo: false,
                canRedo: false,
                activeProcedureId: result.id,
                activeProcedureName: result.name,
                saveStatus: 'idle',
                saveError: null
            });
        }
    };
});
