
import { memo, useEffect } from 'react';
import {
    Handle,
    Position,
    type NodeProps,
    useUpdateNodeInternals,
} from '@xyflow/react';

type BranchBusData = {
    mode?: 'split' | 'merge';
    branchCount?: number;
};

export const BranchBusNode = memo(({ id, data, selected }: NodeProps) => {
    const busData = data as BranchBusData;
    const updateNodeInternals = useUpdateNodeInternals();

    const mode = busData.mode === 'merge' ? 'merge' : 'split';

    const branchCount = Math.max(
        2,
        Math.min(8, Math.floor(Number(busData.branchCount ?? 3)))
    );

    useEffect(() => {
        updateNodeInternals(id);
    }, [id, mode, branchCount, updateNodeInternals]);

    const branchHandles = Array.from(
        { length: branchCount },
        (_, index) => {
            const left = `${((index + 1) / (branchCount + 1)) * 100}%`;

            if (mode === 'split') {
                return (
                    <Handle
                        key={`out-${index + 1}`}
                        id={`out-${index + 1}`}
                        type="source"
                        position={Position.Bottom}
                        style={{ left, zIndex: 10 }}
                    />
                );
            }

            return (
                <Handle
                    key={`in-${index + 1}`}
                    id={`in-${index + 1}`}
                    type="target"
                    position={Position.Top}
                    style={{ left, zIndex: 10 }}
                />
            );
        }
    );

    return (
        <div
            style={{
                width: '100%',
                height: '100%',
                minHeight: 30,
                minWidth: 180,
                background: '#222',
                border: `2px solid ${selected ? '#4a9eff' : '#888'}`,
                borderRadius: 4,
                position: 'relative',
                boxSizing: 'border-box',
            }}
        >
            {mode === 'split' ? (
                <>
                    <Handle
                        id="in"
                        type="target"
                        position={Position.Top}
                        style={{ zIndex: 10 }}
                    />
                    {branchHandles}
                </>
            ) : (
                <>
                    {branchHandles}
                    <Handle
                        id="out"
                        type="source"
                        position={Position.Bottom}
                        style={{ zIndex: 10 }}
                    />
                </>
            )}
        </div>
    );
});

BranchBusNode.displayName = 'BranchBusNode';
