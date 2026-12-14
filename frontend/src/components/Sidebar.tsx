const items = [
    { type: 'technologicalStep', label: 'Шаг' },
    { type: 'logicalTransition', label: 'Переход' },
    { type: 'nestedOperation', label: 'Операция' },
    { type: 'comment', label: 'Комментарий' },
    { type: 'branchBus', label: 'Шина' },
];

export function Sidebar() {
    return (
        <div style={{
            width: 200, height: '100vh', background: '#1e1e1e',
            padding: 12, color: '#eee', borderRight: '1px solid #333',
            boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 8
        }}>
            <h3 style={{ fontSize: 14, margin: '0 0 10px 0', color: '#aaa' }}>Добавить элементы</h3>

            {items.map(i => (
                <div
                    key={i.type}
                    draggable
                    onDragStart={(e) => {
                        e.dataTransfer.setData('application/reactflow', i.type);
                        e.dataTransfer.effectAllowed = 'move';
                    }}
                    style={{
                        padding: 10, background: '#2a2a2a', cursor: 'grab',
                        borderRadius: 4, fontSize: 14, border: '1px solid #444'
                    }}
                >
                    {i.label}
                </div>
            ))}
        </div>
    );
}