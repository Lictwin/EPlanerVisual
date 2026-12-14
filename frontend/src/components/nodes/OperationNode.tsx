import { memo } from 'react';
import { Handle, Position, type NodeProps, NodeResizer } from '@xyflow/react';
import { useEditorStore } from '../../store/useEditorStore'; // Импортируем стор

export const OperationNode = memo(({ data, selected, id }: NodeProps) => {
    const d = data as { title?: string; hasChildren?: boolean; hasError?: boolean };
    const enterNestedGraph = useEditorStore((s) => s.enterNestedGraph);

    return (
        <>
            <NodeResizer isVisible={selected} minWidth={150} minHeight={60} color="#4a9eff" />

            <div
                onDoubleClick={() => enterNestedGraph(id, d.title || 'Операция')} // <--- Двойной клик
                style={{
                    width: '100%', height: '100%',
                    background: '#3a3a3a', color: '#eee',
                    border: `2px solid ${d.hasError ? '#ff4444' : selected ? '#4a9eff' : '#555'}`,
                    borderRadius: 8, padding: 12, boxSizing: 'border-box', position: 'relative',
                    cursor: 'pointer', // Курсор-рука, чтобы было понятно, что можно кликнуть
                }}
                title="Двойной клик, чтобы войти внутрь"
            >
                <Handle type="target" position={Position.Top} id="in" />
                <div style={{ fontWeight: 'bold', marginBottom: 8 }}>{d.title || 'Операция'}</div>
                <div style={{ fontSize: 10, color: '#888' }}>[Двойной клик для входа]</div>
                <Handle type="source" position={Position.Bottom} id="out" />
            </div>
        </>
    );
});
OperationNode.displayName = 'OperationNode';