import { memo } from 'react';
import { Handle, Position, type NodeProps, NodeResizer } from '@xyflow/react';

export const CommentNode = memo(({ data, selected }: NodeProps) => {
    const d = data as { text?: string; attachedTo?: string };

    return (
        <>
            <NodeResizer isVisible={selected} minWidth={150} minHeight={50} color="#4a9eff" />

            {/* Невидимые порты (справа), чтобы React Flow мог красиво рисовать линию */}
            <Handle type="target" position={Position.Top} id="in" style={{ opacity: 0 }} />
            <Handle type="source" position={Position.Right} id="out" style={{ opacity: 0 }} />

            <div style={{
                width: '100%', height: '100%', padding: 12,
                background: 'rgba(255, 255, 150, 0.1)', color: '#fdfd96',
                border: `2px dashed ${selected ? '#4a9eff' : '#666'}`,
                borderRadius: 4, fontSize: 12, boxSizing: 'border-box'
            }}>
                {d.text || 'Комментарий'}
            </div>
        </>
    );
});
CommentNode.displayName = 'CommentNode';