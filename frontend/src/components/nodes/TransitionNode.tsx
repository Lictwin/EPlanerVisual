import { memo } from 'react';
import { Handle, Position, type NodeProps, NodeResizer } from '@xyflow/react';

export const TransitionNode = memo(({ data, selected }: NodeProps) => {
    const d = data as { condition?: string; hasError?: boolean };

    return (
        <>
            <NodeResizer isVisible={selected} minWidth={120} minHeight={30} color="#4a9eff" />

            <div style={{
                width: '100%', height: '100%',
                background: '#2a2a2a', color: '#eee',
                border: `2px solid ${d.hasError ? '#ff4444' : selected ? '#4a9eff' : '#444'}`,
                borderRadius: 20,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 12, boxSizing: 'border-box', position: 'relative'
            }}>
                <Handle type="target" position={Position.Top} id="in" />
                <div>{d.condition || 'Условие'}</div>
                <Handle type="source" position={Position.Bottom} id="out" />
            </div>
        </>
    );
});
TransitionNode.displayName = 'TransitionNode';