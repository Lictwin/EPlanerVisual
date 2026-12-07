import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Node } from '@xyflow/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PropertiesPanel } from '../PropertiesPanel';
import { useEditorStore } from '../../store/useEditorStore';

const updateNodeData = vi.fn();

function selectBranchBus(mode: 'split' | 'merge', branchType: 'AND' | 'OR' = 'AND') {
    const node: Node = {
        id: 'test-bus',
        type: 'branchBus',
        position: { x: 0, y: 0 },
        selected: true,
        data: { mode, branchCount: 2, branchType }
    };

    useEditorStore.setState({
        nodes: [node],
        edges: [],
        updateNodeData
    });
}

describe('PropertiesPanel branch bus settings', () => {
    beforeEach(() => {
        updateNodeData.mockClear();
    });

    afterEach(() => {
        cleanup();
        useEditorStore.setState({ nodes: [], edges: [] });
    });

    it.each([
        ['split', 'Тип ветвления'],
        ['merge', 'Тип объединения']
    ] as const)('shows an AND/OR selector for %s buses', (mode, accessibleName) => {
        selectBranchBus(mode);
        render(<PropertiesPanel />);

        const branchTypeSelect = screen.getByRole('combobox', {
            name: accessibleName
        });

        expect(branchTypeSelect).toBeTruthy();
        expect(branchTypeSelect.querySelector('option[value="AND"]')).toBeTruthy();
        expect(branchTypeSelect.querySelector('option[value="OR"]')).toBeTruthy();
    });

    it('persists OR on a merge bus instead of silently leaving its default AND value', () => {
        selectBranchBus('merge');
        render(<PropertiesPanel />);

        fireEvent.change(screen.getByRole('combobox', {
            name: 'Тип объединения'
        }), { target: { value: 'OR' } });

        expect(updateNodeData).toHaveBeenCalledWith('test-bus', {
            branchType: 'OR'
        });
    });
});
