import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEditorStore } from '../useEditorStore';

describe('useEditorStore save status', () => {
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        useEditorStore.setState({
            activeProcedureId: null,
            activeProcedureName: '',
            nodes: [],
            edges: [],
            saveStatus: 'idle',
            saveError: null
        });
    });

    it('does not apply a stale save error to a newly opened procedure', async () => {
        vi.useFakeTimers();
        let rejectSave!: (error: Error) => void;
        vi.stubGlobal('fetch', vi.fn(() => new Promise((_, reject) => {
            rejectSave = reject;
        })));
        vi.spyOn(console, 'error').mockImplementation(() => undefined);

        useEditorStore.getState().startProcedure(1, 'First');
        useEditorStore.getState().updateNodeData('unused', { value: true });
        await vi.advanceTimersByTimeAsync(3000);
        expect(useEditorStore.getState().saveStatus).toBe('saving');

        useEditorStore.getState().startProcedure(2, 'Second');
        rejectSave(new Error('First procedure failed'));
        await Promise.resolve();
        await Promise.resolve();

        expect(useEditorStore.getState().activeProcedureId).toBe(2);
        expect(useEditorStore.getState().saveStatus).toBe('idle');
        expect(useEditorStore.getState().saveError).toBeNull();
    });
});
