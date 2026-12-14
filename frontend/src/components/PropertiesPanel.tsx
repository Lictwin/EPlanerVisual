import { useEditorStore } from '../store/useEditorStore';
import {
    CONDITION_OPERATORS,
    formatConditionExpression,
    parseConditionExpression,
    type ConditionOperator
} from '../lib/conditionExpression';

export function PropertiesPanel() {
    const { nodes, updateNodeData, updateNodeSize } = useEditorStore();

    const selectedNode = nodes.find(n => n.selected);

    if (!selectedNode) {
        return (
            <div style={{ width: 250, background: '#1e1e1e', borderLeft: '1px solid #333', padding: 12, color: '#888', boxSizing: 'border-box' }}>
                <p>Выберите блок на холсте, чтобы изменить его свойства</p>
            </div>
        );
    }

    const data = selectedNode.data as Record<string, unknown>;
    const currentWidth = selectedNode.width || selectedNode.measured?.width || 200;
    const currentHeight = selectedNode.height || selectedNode.measured?.height || 80;
    const currentCondition = typeof data.condition === 'string' ? data.condition : '';
    const storedConditionParts =
        typeof data.conditionVariable === 'string' &&
        typeof data.conditionOperator === 'string' &&
        CONDITION_OPERATORS.includes(data.conditionOperator as ConditionOperator) &&
        typeof data.conditionValue === 'string'
            ? {
                variable: data.conditionVariable,
                operator: data.conditionOperator as ConditionOperator,
                value: data.conditionValue
            }
            : null;
    const parsedConditionParts = parseConditionExpression(currentCondition);
    const storedPartsMatchCondition = storedConditionParts !== null &&
        (currentCondition.trim().length === 0 ||
            formatConditionExpression(storedConditionParts) === currentCondition.trim());
    const conditionParts = parsedConditionParts ??
        (storedPartsMatchCondition ? storedConditionParts : null);
    const canUseConditionBuilder = currentCondition.trim().length === 0 || conditionParts !== null;
    const knownVariables = [...new Set(nodes.flatMap(node => {
        const variables = node.data?.variables;
        if (Array.isArray(variables)) {
            return variables.filter((value): value is string => typeof value === 'string');
        }
        if (typeof variables === 'string') {
            return variables.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean);
        }
        return [];
    }))];
    const updateConditionPart = (patch: Partial<{ variable: string; operator: ConditionOperator; value: string }>) => {
        const next = {
            variable: conditionParts?.variable ?? '',
            operator: conditionParts?.operator ?? '==',
            value: conditionParts?.value ?? '',
            ...patch
        };
        updateNodeData(selectedNode.id, {
            conditionVariable: next.variable,
            conditionOperator: next.operator,
            conditionValue: next.value,
            condition: formatConditionExpression(next)
        });
    };

    return (
        <div style={{ width: 250, background: '#1e1e1e', borderLeft: '1px solid #333', padding: 12, color: '#eee', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <h3 style={{ margin: 0, fontSize: 14, color: '#aaa' }}>Свойства блока</h3>
            <div style={{ fontSize: 12, color: '#666' }}>Тип: {selectedNode.type}</div>

            <div style={{ display: 'flex', gap: 10 }}>
                <div style={{ flex: 1 }}>
                    <label style={{ fontSize: 12 }}>Ширина:</label>
                    <input
                        type="number" value={Math.round(currentWidth)}
                        onChange={(e) => updateNodeSize(selectedNode.id, Number(e.target.value), currentHeight)}
                        style={{ width: '100%', padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4, boxSizing: 'border-box' }}
                    />
                </div>
                <div style={{ flex: 1 }}>
                    <label style={{ fontSize: 12 }}>Высота:</label>
                    <input
                        type="number" value={Math.round(currentHeight)}
                        onChange={(e) => updateNodeSize(selectedNode.id, currentWidth, Number(e.target.value))}
                        style={{ width: '100%', padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4, boxSizing: 'border-box' }}
                    />
                </div>
            </div>

            {selectedNode.type === 'branchBus' && (
                <>
                    <label style={{ fontSize: 12 }}>Режим шины:</label>
                    <select
                        aria-label="Режим шины"
                        value={data.mode === 'merge' ? 'merge' : 'split'}
                        onChange={(e) => {
                            const connected = useEditorStore.getState().edges.some(
                                edge => edge.source === selectedNode.id || edge.target === selectedNode.id
                            );
                            if (connected) {
                                alert('Чтобы изменить режим шины, сначала удалите её связи.');
                                return;
                            }
                            updateNodeData(selectedNode.id, { mode: e.target.value });
                        }}
                        style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }}
                    >
                        <option value="split">Разветвление (1 вход → несколько выходов)</option>
                        <option value="merge">Объединение (несколько входов → 1 выход)</option>
                    </select>
                    <label style={{ fontSize: 12 }}>
                        {data.mode === 'merge' ? 'Тип объединения:' : 'Тип ветвления:'}
                    </label>
                    <select
                        aria-label={data.mode === 'merge' ? 'Тип объединения' : 'Тип ветвления'}
                        value={String(data.branchType ?? 'AND').toUpperCase() === 'OR' ? 'OR' : 'AND'}
                        onChange={(e) => updateNodeData(selectedNode.id, { branchType: e.target.value })}
                        style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }}
                    >
                        <option value="AND">Параллельное (И)</option>
                        <option value="OR">Альтернативное (ИЛИ)</option>
                    </select>
                    <div style={{ fontSize: 11, color: '#888', lineHeight: 1.4 }}>
                        {data.mode === 'merge'
                            ? 'Тип объединения должен соответствовать типу связанной шины разветвления: «И» или «ИЛИ».'
                            : 'Для технологического возврата выберите «ИЛИ»: одна ветвь должна возвращать процесс в цикл, другая — вести к конечному шагу или завершающему переходу с условием.'}
                    </div>
                    <label style={{ fontSize: 12 }}>Количество ветвей:</label>
                    <input
                        type="number" min={2} max={8}
                        value={Math.max(2, Math.min(8, Number(data.branchCount ?? 3)))}
                        onChange={(e) => {
                            const connected = useEditorStore.getState().edges.some(
                                edge => edge.source === selectedNode.id || edge.target === selectedNode.id
                            );
                            if (connected) {
                                alert('Чтобы изменить количество ветвей, сначала удалите связи шины.');
                                return;
                            }
                            updateNodeData(selectedNode.id, { branchCount: Math.max(2, Math.min(8, Number(e.target.value) || 2)) });
                        }}
                        style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }}
                    />
                    <div style={{ fontSize: 11, color: '#888', lineHeight: 1.4 }}>
                        Старые шины автоматически считаются шинами разветвления с тремя выходами.
                    </div>
                </>
            )}

            {selectedNode.type === 'technologicalStep' && (
                <>
                    <label style={{ fontSize: 12 }}>Название:</label>
                    <input type="text" value={typeof data.title === 'string' ? data.title : ''} onChange={(e) => updateNodeData(selectedNode.id, { title: e.target.value })} style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }} />
                    <label style={{ fontSize: 12 }}>Номер шага:</label>
                    <input type="number" min={1} value={typeof data.stepNumber === 'number' ? data.stepNumber : 1} onChange={(e) => updateNodeData(selectedNode.id, { stepNumber: Math.max(1, Number(e.target.value) || 1) })} style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }} />
                    <label style={{ fontSize: 12 }}>ID элемента в EPlaner (необязательно):</label>
                    <input type="text" value={typeof data.exportId === 'string' ? data.exportId : ''} placeholder="По умолчанию — внутренний ID" onChange={(e) => updateNodeData(selectedNode.id, { exportId: e.target.value })} style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }} />
                    <label style={{ fontSize: 12 }}>Алгоритм / действие:</label>
                    <input type="text" list="step-action-suggestions" value={typeof data.actionType === 'string' ? data.actionType : ''} placeholder="Например, CIP_CLEANING" onChange={(e) => updateNodeData(selectedNode.id, { actionType: e.target.value })} style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }} />
                    <datalist id="step-action-suggestions">
                        <option value="POSITIONING">Позиционирование</option>
                        <option value="CIP_CLEANING">Чистка (CIP)</option>
                    </datalist>
                    <label style={{ fontSize: 12 }}>Технологические переменные (по одной на строку):</label>
                    <textarea value={Array.isArray(data.variables) ? data.variables.filter((value): value is string => typeof value === 'string').join('\n') : typeof data.variables === 'string' ? data.variables : ''} onChange={(e) => updateNodeData(selectedNode.id, { variables: e.target.value.split(/[\n,;]+/).map(value => value.trim()).filter(Boolean) })} rows={3} style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4, resize: 'vertical' }} />
                </>
            )}

            {selectedNode.type === 'logicalTransition' && (
                <>
                    <label style={{ fontSize: 12 }}>ID элемента в EPlaner (необязательно):</label>
                    <input
                        type="text"
                        value={typeof data.exportId === 'string' ? data.exportId : ''}
                        placeholder="По умолчанию — внутренний ID"
                        onChange={(e) => updateNodeData(selectedNode.id, { exportId: e.target.value })}
                        style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }}
                    />
                    {canUseConditionBuilder && (
                        <>
                    <label style={{ fontSize: 12 }}>Переменная:</label>
                    <input
                        type="text"
                        list={`transition-variables-${selectedNode.id}`}
                        value={conditionParts?.variable ?? ''}
                        placeholder="Например, F_Milk_Level"
                        onChange={(e) => updateConditionPart({ variable: e.target.value })}
                        style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }}
                    />
                    <datalist id={`transition-variables-${selectedNode.id}`}>
                        {knownVariables.map(variable => (
                            <option key={variable} value={variable} />
                        ))}
                    </datalist>
                    <label style={{ fontSize: 12 }}>Оператор сравнения:</label>
                    <select
                        value={conditionParts?.operator ?? '=='}
                        onChange={(e) => updateConditionPart({ operator: e.target.value as ConditionOperator })}
                        style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }}
                    >
                        {CONDITION_OPERATORS.map(operator => (
                            <option key={operator} value={operator}>{operator}</option>
                        ))}
                    </select>
                    <label style={{ fontSize: 12 }}>Значение:</label>
                    <input
                        type="text"
                        value={conditionParts?.value ?? ''}
                        placeholder="Например, 0"
                        onChange={(e) => updateConditionPart({ value: e.target.value })}
                        style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }}
                    />
                        </>
                    )}
                    {!canUseConditionBuilder && (
                        <div style={{ fontSize: 11, color: '#aaa', lineHeight: 1.4 }}>
                            Для сложного логического выражения используйте текстовое поле ниже.
                        </div>
                    )}
                    <label style={{ fontSize: 12 }}>Итоговое условие:</label>
                    <input
                        type="text"
                        value={currentCondition}
                        placeholder="Можно ввести сложное условие вручную"
                        onChange={(e) => {
                            const parsed = parseConditionExpression(e.target.value);
                            updateNodeData(selectedNode.id, {
                                condition: e.target.value,
                                conditionVariable: parsed?.variable ?? '',
                                conditionOperator: parsed?.operator ?? '==',
                                conditionValue: parsed?.value ?? ''
                            });
                        }}
                        style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }}
                    />
                    <label style={{ fontSize: 12 }}>Максимальное время ожидания, сек.:</label>
                    <input type="number" min={0} value={data.timeout === undefined || data.timeout === null ? '' : Number(data.timeout)} placeholder="Без ограничения" onChange={(e) => updateNodeData(selectedNode.id, { timeout: e.target.value === '' ? null : Math.max(0, Number(e.target.value) || 0) })} style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }} />
                </>
            )}

            {selectedNode.type === 'nestedOperation' && (
                <>
                    <label style={{ fontSize: 12 }}>Название операции:</label>
                    <input type="text" value={typeof data.title === 'string' ? data.title : ''} onChange={(e) => updateNodeData(selectedNode.id, { title: e.target.value })} style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }} />
                </>
            )}

            {selectedNode.type === 'comment' && (
                <>
                    <label style={{ fontSize: 12 }}>Текст комментария:</label>
                    <textarea value={typeof data.text === 'string' ? data.text : ''} onChange={(e) => updateNodeData(selectedNode.id, { text: e.target.value })} style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4, minHeight: 60 }} />

                    <label style={{ fontSize: 12 }}>Привязать к блоку:</label>
                    <select
                        value={typeof data.attachedTo === 'string' ? data.attachedTo : ''}
                        onChange={(e) => updateNodeData(selectedNode.id, { attachedTo: e.target.value })} // Просто сохраняем ID
                        style={{ padding: 6, background: '#2a2a2a', border: '1px solid #444', color: '#fff', borderRadius: 4 }}
                    >
                        <option value="">-- Не привязан --</option>
                        {nodes
                            .filter(n => n.id !== selectedNode.id && n.type !== 'comment')
                            .map(n => (
                                <option key={n.id} value={n.id}>
                                    {n.type === 'technologicalStep' ? `Шаг ${n.data.stepNumber}: ${n.data.title}` :
                                        n.type === 'nestedOperation' ? `Операция: ${n.data.title}` :
                                            n.type === 'logicalTransition' ? `Условие: ${n.data.condition}` : 'Блок'}
                                </option>
                            ))}
                    </select>
                </>
            )}
        </div>
    );
}
