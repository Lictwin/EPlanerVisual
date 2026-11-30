
import {
    ReactFlow,
    Background,
    BackgroundVariant,
    Controls,
    MiniMap,
    useReactFlow,
    type NodeTypes,
    ReactFlowProvider,
    type Connection
} from '@xyflow/react';

import '@xyflow/react/dist/style.css';
import './Canvas.css';

import { useCallback, useMemo, useEffect, useState } from 'react';
import type { DragEvent } from 'react';

import { useEditorStore } from '../store/useEditorStore';
import { nodeTypes } from './nodes';
import { canConnect } from '../lib/connectionRules';
import { applyElkLayout } from '../lib/layout';
import { validateGraph } from '../lib/validateGraph';
import { formatExportError } from '../lib/exportError';

const types = nodeTypes as unknown as NodeTypes;

type CanvasProps = {
    onBack?: () => void;
};

function CanvasInner({ onBack }: CanvasProps) {
    const {
        nodes,
        edges,
        onNodesChange,
        onEdgesChange,
        addNode,
        addEdge,
        applyLayout,
        linkComment,
        undo,
        redo,
        canUndo,
        canRedo,
        breadcrumbs,
        goBack,
        navigateToGraph,
        activeProcedureId,
        activeProcedureName
    } = useEditorStore();

    const { screenToFlowPosition, fitView, zoomIn, zoomOut } = useReactFlow();

    const [exporting, setExporting] = useState(false);
    const isRootGraph = breadcrumbs.length === 1;

    // 1. Автоматическая привязка комментариев.
    // Эта связь производная от attachedTo и не должна быть отдельным шагом Undo.
    useEffect(() => {
        const comments = nodes.filter(
            node => node.type === 'comment' && node.data.attachedTo
        );

        comments.forEach(comment => {
            const targetId = comment.data.attachedTo as string;
            const edgeId = `comment_edge_${comment.id}`;
            const currentEdge = edges.find(edge => edge.id === edgeId);

            if (!currentEdge || currentEdge.target !== targetId) {
                linkComment(comment.id, targetId, { recordHistory: false });
            }
        });
    }, [nodes, edges, linkComment]);

    // Undo/Redo hotkeys. Do not intercept native text-editing shortcuts
    // while the user is typing in a property field or editable element.
    useEffect(() => {
        const isEditableTarget = (target: EventTarget | null): boolean => {
            if (!(target instanceof HTMLElement)) return false;

            return (
                target.isContentEditable ||
                target.closest('[contenteditable="true"]') !== null ||
                ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
            );
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (
                !(event.ctrlKey || event.metaKey) ||
                event.altKey ||
                isEditableTarget(event.target)
            ) {
                return;
            }

            const key = event.key.toLowerCase();

            if (key === 'z') {
                event.preventDefault();
                if (event.shiftKey) {
                    redo();
                } else {
                    undo();
                }
            } else if (key === 'y') {
                event.preventDefault();
                redo();
            }
        };

        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [undo, redo]);

    // 2. Drag and drop
    const onDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
    }, []);

    const onDrop = useCallback((event: DragEvent<HTMLDivElement>) => {
        event.preventDefault();

        const type = event.dataTransfer.getData('application/reactflow');
        if (!type) return;

        const position = screenToFlowPosition({
            x: event.clientX,
            y: event.clientY
        });

        let data: Record<string, unknown> = {};

        if (type === 'technologicalStep') {
            const stepsCount = nodes.filter(
                node => node.type === 'technologicalStep'
            ).length;

            data = {
                stepNumber: stepsCount + 1,
                title: 'Новый шаг'
            };
        }

        if (type === 'logicalTransition') {
            data = { condition: 'Условие' };
        }

        if (type === 'nestedOperation') {
            data = {
                title: 'Новая операция',
                hasChildren: true
            };
        }

        if (type === 'comment') {
            data = { text: 'Новый комментарий' };
        }

        if (type === 'branchBus') {
            data = {
                mode: 'split',
                branchCount: 3,
                branchType: 'AND'
            };
        }

        addNode({
            id: `${type}_${crypto.randomUUID()}`,
            type,
            position,
            data,
            width: 200,
            height:
                type === 'logicalTransition' || type === 'branchBus'
                    ? 40
                    : 80
        });
    }, [screenToFlowPosition, addNode, nodes]);

    // 3. Валидация связей
    const onConnect = useCallback((connection: Connection) => {
        const source = nodes.find(node => node.id === connection.source);
        const target = nodes.find(node => node.id === connection.target);

        if (!source || !target) return;
        if (source.type === 'comment' || target.type === 'comment') {
            return;
        }

        const result = canConnect(source, target, edges, connection, nodes);

        if (!result.ok) {
            const reason = 'reason' in result
                ? result.reason
                : undefined;

            let msg = 'Недопустимое соединение';

            switch (reason) {
                case 'STEP_TO_STEP':
                    msg = 'Нельзя соединять Шаг напрямую с Шагом! Нужен Переход.';
                    break;

                case 'SAME_NODE':
                    msg = 'Нельзя соединять блок с самим собой!';
                    break;

                case 'CYCLE':
                    msg = 'Петля допустима только через Переход с условием и шину разветвления ИЛИ, у которой отдельная ветвь ведёт к конечному шагу или завершающему переходу с условием.';
                    break;

                case 'TRANSITION_TO_TRANSITION':
                    msg = 'Нельзя соединять Переход с Переходом!';
                    break;

                case 'INVALID_BUS_HANDLE':
                    msg = 'Для этого режима шины выбран неправильный порт.';
                    break;

                case 'BUS_PORT_OCCUPIED':
                    msg = 'Этот порт шины уже подключён.';
                    break;
            }

            alert(msg);
            return;
        }

        addEdge({
            ...connection,
            id: `edge_${crypto.randomUUID()}`,
            type: 'smoothstep'
        });
    }, [nodes, edges, addEdge]);

    // 4. Автоматическое выравнивание
    const onLayout = useCallback(async () => {
        try {
            const layoutedNodes = await applyElkLayout(nodes, edges);

            applyLayout(layoutedNodes);

            requestAnimationFrame(() => {
                fitView({ padding: 0.2 });
            });
        } catch (error) {
            console.error('Ошибка ELK раскладки:', error);
            alert('Не удалось выполнить автоматическую раскладку.');
        }
    }, [nodes, edges, applyLayout, fitView]);

    // 5. Валидация схемы
    const validationErrors = useMemo(
        () => validateGraph(nodes, edges),
        [nodes, edges]
    );

    const hasErrors = validationErrors.length > 0;

    const nodesWithErrors = useMemo(() => nodes.map(node => {
        const hasError = validationErrors.some(
            error => error.nodeId === node.id
        );

        return {
            ...node,
            data: { ...node.data, hasError },
            style: hasError
                ? {
                    ...node.style,
                    outline: '2px solid #ff4444',
                    outlineOffset: 3,
                    boxShadow: '0 0 0 4px rgba(255, 68, 68, 0.18)'
                }
                : node.style
        };
    }), [nodes, validationErrors]);

    // 6. Экспорт в EPlaner
    const handleExport = async () => {
        if (!isRootGraph) {
            alert('Для экспорта вернитесь на главную схему. Вложенные операции будут включены автоматически.');
            return;
        }

        if (!activeProcedureId) {
            alert('Сначала сохрани процедуру.');
            return;
        }

        if (hasErrors) {
            alert('Исправь ошибки схемы перед экспортом.');
            return;
        }

        try {
            setExporting(true);

            const response = await fetch(
                `http://localhost:3001/api/procedures/${activeProcedureId}/export`,
                {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        raw_canvas_data: { nodes, edges }
                    })
                }
            );

            if (!response.ok) {
                const result = await response.json().catch(() => ({}));
                throw new Error(formatExportError(result));
            }

            const blob = await response.blob();
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');

            link.href = url;
            link.download = `${activeProcedureName || 'procedure'}.json`;

            document.body.appendChild(link);
            link.click();
            link.remove();

            URL.revokeObjectURL(url);

        } catch (error) {
            alert(
                error instanceof Error
                    ? error.message
                    : 'Ошибка экспорта'
            );
        } finally {
            setExporting(false);
        }
    };

    return (
        <div
            style={{
                width: '100%',
                height: '100vh',
                background: '#1a1a1a',
                position: 'relative'
            }}
        >
            {/* Панель управления и навигация расположены отдельными строками. */}
            <div className="canvas-header">
                <div className="canvas-toolbar" aria-label="Панель инструментов редактора">
                    {breadcrumbs.length > 1 && (
                        <button
                            onClick={goBack}
                            className="canvas-button canvas-button-secondary"
                        >
                            ← Назад к родительской схеме
                        </button>
                    )}

                    {onBack && (
                        <button
                            onClick={onBack}
                            className="canvas-button canvas-button-secondary"
                        >
                            К списку схем
                        </button>
                    )}

                    <button
                        type="button"
                        onClick={undo}
                        disabled={!canUndo}
                        title="Отменить последнее действие (Ctrl+Z)"
                        className="canvas-button canvas-button-secondary"
                    >
                        ↶ Отменить
                    </button>

                    <button
                        type="button"
                        onClick={redo}
                        disabled={!canRedo}
                        title="Повторить отменённое действие (Ctrl+Y)"
                        className="canvas-button canvas-button-secondary"
                    >
                        ↷ Повторить
                    </button>

                    <button
                        onClick={onLayout}
                        className="canvas-button canvas-button-primary"
                    >
                        Выровнять
                    </button>

                    <button
                        disabled={!isRootGraph || hasErrors || exporting}
                        onClick={handleExport}
                        title={!isRootGraph
                            ? 'Вернитесь на главную схему для экспорта всей процедуры'
                            : 'Экспортировать процедуру вместе со всеми вложенными графами'}
                        className="canvas-button canvas-button-export"
                    >
                        {!isRootGraph
                            ? 'Экспорт из главной схемы'
                            : hasErrors
                                ? 'Есть ошибки'
                                : exporting
                                    ? 'Экспорт...'
                                    : 'Экспорт в EPlaner'}
                    </button>
                </div>

                <nav className="canvas-breadcrumbs" aria-label="Путь вложенности схемы">
                    {breadcrumbs.map((crumb, index) => (
                        <div className="canvas-breadcrumb-item" key={crumb.id}>
                            {index > 0 && <span className="canvas-breadcrumb-separator">›</span>}
                            {index < breadcrumbs.length - 1 ? (
                                <button
                                    type="button"
                                    className="canvas-breadcrumb-link"
                                    onClick={() => void navigateToGraph(index)}
                                >
                                    {crumb.title}
                                </button>
                            ) : (
                                <span className="canvas-breadcrumb-current" aria-current="page">
                                    {crumb.title}
                                </span>
                            )}
                        </div>
                    ))}
                </nav>
            </div>

            {/* Вывод ошибок */}
            {hasErrors && (
                <div
                    style={{
                        position: 'absolute',
                        top: 118,
                        left: 20,
                        zIndex: 10,
                        background: 'rgba(255, 68, 68, 0.9)',
                        color: 'white',
                        padding: '8px 12px',
                        borderRadius: 4,
                        fontSize: 12,
                        maxWidth: 350,
                        pointerEvents: 'none'
                    }}
                >
                    <div style={{ fontWeight: 'bold', marginBottom: 6 }}>
                        Найдено ошибок: {validationErrors.length}
                    </div>

                    {validationErrors.map((error, index) => (
                        <div
                            key={`${error.code}-${error.nodeId ?? index}`}
                            style={{ marginBottom: 4 }}
                        >
                            • {error.message}
                            {error.nodeId ? ' (блок выделен красным)' : ''}
                        </div>
                    ))}
                </div>
            )}

            {/* Панель масштабирования */}
            <div
                style={{
                    position: 'absolute',
                    top: 20,
                    right: 20,
                    zIndex: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 5
                }}
            >
                <button
                    onClick={() => zoomIn({ duration: 300 })}
                    style={{
                        width: 40,
                        height: 40,
                        background: '#2a2a2a',
                        color: '#fff',
                        border: '1px solid #444',
                        borderRadius: 4,
                        cursor: 'pointer',
                        fontSize: 20
                    }}
                >
                    +
                </button>

                <button
                    onClick={() => zoomOut({ duration: 300 })}
                    style={{
                        width: 40,
                        height: 40,
                        background: '#2a2a2a',
                        color: '#fff',
                        border: '1px solid #444',
                        borderRadius: 4,
                        cursor: 'pointer',
                        fontSize: 20
                    }}
                >
                    −
                </button>

                <button
                    onClick={() => fitView({ padding: 0.2, duration: 300 })}
                    style={{
                        width: 40,
                        height: 40,
                        background: '#2a2a2a',
                        color: '#fff',
                        border: '1px solid #444',
                        borderRadius: 4,
                        cursor: 'pointer',
                        fontSize: 14
                    }}
                >
                    ⛶
                </button>
            </div>

            <ReactFlow
                nodes={nodesWithErrors}
                edges={edges}
                onNodesChange={onNodesChange}
                onEdgesChange={onEdgesChange}
                onDragOver={onDragOver}
                onDrop={onDrop}
                onConnect={onConnect}
                nodeTypes={types}
                fitView
            >
                <Background
                    variant={BackgroundVariant.Lines}
                    gap={20}
                    size={1}
                    color="#444"
                />
                <Controls />
                <MiniMap />
            </ReactFlow>
        </div>
    );
}

export function Canvas({ onBack }: CanvasProps) {
    return (
        <div style={{ width: '100%', height: '100vh' }}>
            <ReactFlowProvider>
                <CanvasInner onBack={onBack} />
            </ReactFlowProvider>
        </div>
    );
}
