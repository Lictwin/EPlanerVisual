import { describe, it, expect } from 'vitest';
import { canConnect } from '../connectionRules';
import type { Node } from '@xyflow/react';

const n = (id: string, type: string): Node => ({ id, type, position: { x: 0, y: 0 }, data: {} });

describe('Правила соединения', () => {
    it('Разрешает Шаг -> Переход', () => {
        const res = canConnect(n('1', 'technologicalStep'), n('2', 'logicalTransition'), []);
        expect(res.ok).toBe(true);
    });

    it('Запрещает Шаг -> Шаг', () => {
        const res = canConnect(n('1', 'technologicalStep'), n('2', 'technologicalStep'), []);
        expect(res).toEqual({ ok: false, reason: 'STEP_TO_STEP' });
    });

    it('Запрещает циклы', () => {
        const edges = [{ id: 'e1', source: '1', target: '2' }];
        const res = canConnect(n('2', 'logicalTransition'), n('1', 'technologicalStep'), edges);
        expect(res).toEqual({ ok: false, reason: 'CYCLE' });
    });
});
describe('Правила подключения шин', () => {
    it('Разрешает выход из шины разветвления через out-N', () => {
        const bus = { ...n('bus', 'branchBus'), data: { mode: 'split' } };
        const res = canConnect(bus, n('step', 'technologicalStep'), [], { sourceHandle: 'out-2' });
        expect(res.ok).toBe(true);
    });

    it('Запрещает выход из шины разветвления через обычный out', () => {
        const bus = { ...n('bus', 'branchBus'), data: { mode: 'split' } };
        const res = canConnect(bus, n('step', 'technologicalStep'), [], { sourceHandle: 'out' });
        expect(res).toEqual({ ok: false, reason: 'INVALID_BUS_HANDLE' });
    });

    it('Разрешает вход в шину объединения через in-N', () => {
        const bus = { ...n('bus', 'branchBus'), data: { mode: 'merge' } };
        const res = canConnect(n('step', 'technologicalStep'), bus, [], { targetHandle: 'in-2' });
        expect(res.ok).toBe(true);
    });

    it('Запрещает повторно использовать один порт шины', () => {
        const bus = { ...n('bus', 'branchBus'), data: { mode: 'split' } };
        const edges = [{ id: 'e1', source: 'bus', sourceHandle: 'out-1', target: 'step1' }];
        const res = canConnect(bus, n('step2', 'technologicalStep'), edges, { sourceHandle: 'out-1' });
        expect(res).toEqual({ ok: false, reason: 'BUS_PORT_OCCUPIED' });
    });
});
