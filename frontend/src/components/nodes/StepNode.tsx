import { memo } from 'react';
import { Handle, Position, type NodeProps, NodeResizer } from '@xyflow/react';

export type StepNodeData = {
    stepNumber: number;
    title: string;
    hasError?: boolean
};

export const StepNode = memo(({ data, selected }: NodeProps) => {
    const d = data as unknown as StepNodeData;

    return (
        <>
            <NodeResizer
                isVisible={selected}
                minWidth={150}
                minHeight={60}
                color="#4a9eff"
            />

            <div style={{
                width: '100%',
                height: '100%',
                padding: 12,
                background: '#2a2a2a',
                color: '#eee',
                border: `2px solid ${d.hasError ? '#ff4444' : selected ? '#4a9eff' : '#444'}`,
                borderRadius: 6,
                fontSize: 14,
                boxSizing: 'border-box',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'center',
                position: 'relative'
            }}>
                <Handle type="target" position={Position.Top} id="in" />
                <div style={{ fontWeight: 'bold', fontSize: 16 }}>{d.stepNumber}</div>
                <div>{d.title}</div>
                <Handle type="source" position={Position.Bottom} id="out" />
            </div>
        </>
    );
});

StepNode.displayName = 'StepNode';