
import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Canvas } from './components/Canvas';
import { Sidebar } from './components/Sidebar';
import { PropertiesPanel } from './components/PropertiesPanel';
import { useEditorStore } from './store/useEditorStore';

const API_URL = 'http://localhost:3000/api/procedures';

type ProcedureSummary = {
    id: number;
    name: string;
    created_at: string;
    data_size: number;
};

export default function App() {
    const [screen, setScreen] = useState<'list' | 'editor'>('list');
    const [createDialogOpen, setCreateDialogOpen] = useState(false);
    const [newProcedureName, setNewProcedureName] = useState('Новая схема');
    const [creating, setCreating] = useState(false);
    const [procedures, setProcedures] = useState<ProcedureSummary[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState('');
    const [busyId, setBusyId] = useState<number | null>(null);
    const [importing, setImporting] = useState(false);
    const importInputRef = useRef<HTMLInputElement>(null);

    // Состояния окна переименования
    const [renameTarget, setRenameTarget] = useState<ProcedureSummary | null>(null);
    const [renameName, setRenameName] = useState('');
    const [renaming, setRenaming] = useState(false);

    const startProcedure = useEditorStore(state => state.startProcedure);
    const loadProcedure = useEditorStore(state => state.loadProcedure);

    // Загрузка списка схем
    const refreshProcedures = useCallback(async () => {
        setLoading(true);
        setError('');

        try {
            const response = await fetch(API_URL);
            const data = await response.json();

            if (!response.ok) {
                throw new Error(data.error || 'Не удалось получить список схем');
            }

            setProcedures(data);
        } catch (err) {
            setError(
                err instanceof Error
                    ? err.message
                    : 'Ошибка соединения с backend'
            );
        } finally {
            setLoading(false);
        }
    }, []);

    // Первоначальная загрузка
    useEffect(() => {
        let cancelled = false;

        const loadInitialProcedures = async () => {
            try {
                const response = await fetch(API_URL);
                const data = await response.json();

                if (!response.ok) {
                    throw new Error(
                        data.error || 'Не удалось получить список схем'
                    );
                }

                if (!cancelled) {
                    setProcedures(data);
                }
            } catch (err) {
                if (!cancelled) {
                    setError(
                        err instanceof Error
                            ? err.message
                            : 'Ошибка соединения с backend'
                    );
                }
            } finally {
                if (!cancelled) {
                    setLoading(false);
                }
            }
        };

        void loadInitialProcedures();

        return () => {
            cancelled = true;
        };
    }, []);

    // Создание схемы
    const createProcedure = async () => {
        const name = newProcedureName.trim();

        if (!name) {
            alert('Название схемы не может быть пустым.');
            return;
        }

        setCreating(true);

        try {
            const response = await fetch(API_URL, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    name,
                    raw_canvas_data: { nodes: [], edges: [] }
                })
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(result.error || 'Не удалось создать схему');
            }

            setCreateDialogOpen(false);
            startProcedure(result.id, result.name);
            setScreen('editor');
        } catch (err) {
            alert(
                err instanceof Error
                    ? err.message
                    : 'Ошибка создания схемы'
            );
        } finally {
            setCreating(false);
        }
    };

    // Импорт JSON создаёт отдельную новую схему и не изменяет существующие.
    const handleImportFile = async (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = '';
        if (!file) return;

        if (!file.name.toLowerCase().endsWith('.json')) {
            alert('Выберите файл с расширением .json.');
            return;
        }

        if (file.size > 25 * 1024 * 1024) {
            alert('Файл слишком большой. Максимальный размер — 25 МБ.');
            return;
        }

        setImporting(true);

        try {
            let document: unknown;

            try {
                document = JSON.parse(await file.text());
            } catch {
                throw new Error('Файл не является корректным JSON. Проверьте его содержимое.');
            }

            const response = await fetch(`${API_URL}/import`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ document, fileName: file.name })
            });

            const result = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(result.error || 'Не удалось импортировать JSON.');
            }

            await loadProcedure(result.id);
            setScreen('editor');
        } catch (err) {
            alert(err instanceof Error ? err.message : 'Ошибка импорта JSON.');
            void refreshProcedures();
        } finally {
            setImporting(false);
        }
    };

    // Открытие схемы
    const openProcedure = async (id: number) => {
        setBusyId(id);

        try {
            await loadProcedure(id);
            setScreen('editor');
        } catch (err) {
            alert(
                err instanceof Error
                    ? err.message
                    : 'Не удалось открыть схему'
            );
        } finally {
            setBusyId(null);
        }
    };

    // Открытие окна переименования
    const renameProcedure = (procedure: ProcedureSummary) => {
        setRenameTarget(procedure);
        setRenameName(procedure.name);
    };

    // Сохранение нового названия
    const submitRename = async () => {
        if (!renameTarget || renaming) return;

        const name = renameName.trim();

        if (!name) {
            alert('Название схемы не может быть пустым.');
            return;
        }

        setRenaming(true);

        try {
            const response = await fetch(`${API_URL}/${renameTarget.id}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ name })
            });

            const result = await response.json().catch(() => ({}));

            if (!response.ok) {
                throw new Error(
                    result.error || 'Не удалось переименовать схему'
                );
            }

            setRenameTarget(null);
            await refreshProcedures();
        } catch (err) {
            alert(
                err instanceof Error
                    ? err.message
                    : 'Ошибка переименования'
            );
        } finally {
            setRenaming(false);
        }
    };

    // Удаление схемы
    const deleteProcedure = async (procedure: ProcedureSummary) => {
        if (
            !confirm(
                `Удалить схему «${procedure.name}»? Это действие нельзя отменить.`
            )
        ) {
            return;
        }

        try {
            const response = await fetch(`${API_URL}/${procedure.id}`, {
                method: 'DELETE'
            });

            const result = await response.json();

            if (!response.ok) {
                throw new Error(
                    result.error || 'Не удалось удалить схему'
                );
            }

            await refreshProcedures();
        } catch (err) {
            alert(
                err instanceof Error
                    ? err.message
                    : 'Ошибка удаления'
            );
        }
    };

    // Возврат из редактора к списку
    const backToList = () => {
        setScreen('list');
        void refreshProcedures();
    };

    if (screen === 'editor') {
        return (
            <div
                style={{
                    display: 'flex',
                    width: '100vw',
                    height: '100vh'
                }}
            >
                <Sidebar />

                <div style={{ flex: 1, minWidth: 0 }}>
                    <Canvas onBack={backToList} />
                </div>

                <PropertiesPanel />
            </div>
        );
    }

    return (
        <main
            style={{
                minHeight: '100vh',
                boxSizing: 'border-box',
                padding: '42px clamp(20px, 6vw, 88px)',
                background: '#171717',
                color: '#f2f2f2',
                fontFamily: 'Arial, sans-serif'
            }}
        >
            <div style={{ maxWidth: 1100, margin: '0 auto' }}>
                <header
                    style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 20,
                        flexWrap: 'wrap',
                        marginBottom: 32
                    }}
                >
                    <div>
                        <h1 style={{ margin: 0, fontSize: 30 }}>
                            EPlaner
                        </h1>

                        <p style={{ color: '#aaa', margin: '8px 0 0' }}>
                            Мои технологические схемы
                        </p>
                    </div>

                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                        <input
                            ref={importInputRef}
                            type="file"
                            accept=".json,application/json"
                            aria-label="Выбрать JSON-файл для импорта"
                            data-testid="procedure-json-import"
                            onChange={handleImportFile}
                            style={{ display: 'none' }}
                        />

                        <button
                            type="button"
                            disabled={importing}
                            onClick={() => importInputRef.current?.click()}
                            style={{ ...secondaryButton, opacity: importing ? 0.7 : 1 }}
                        >
                            {importing ? 'Импортирую…' : 'Импорт JSON'}
                        </button>

                        <button
                            type="button"
                            onClick={() => {
                                setNewProcedureName('Новая схема');
                                setCreateDialogOpen(true);
                            }}
                            style={primaryButton}
                        >
                            ＋ Создать новую схему
                        </button>
                    </div>
                </header>

                {createDialogOpen && (
                    <div
                        style={{
                            position: 'fixed',
                            inset: 0,
                            zIndex: 1000,
                            background: 'rgba(0, 0, 0, 0.65)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: 20
                        }}
                    >
                        <form
                            onSubmit={(event) => {
                                event.preventDefault();
                                void createProcedure();
                            }}
                            style={{
                                width: '100%',
                                maxWidth: 420,
                                background: '#252525',
                                border: '1px solid #444',
                                borderRadius: 12,
                                padding: 24,
                                boxShadow: '0 16px 48px rgba(0,0,0,0.4)'
                            }}
                        >
                            <h2 style={{ marginTop: 0 }}>
                                Создание новой схемы
                            </h2>

                            <label style={{ display: 'block', marginBottom: 8 }}>
                                Название схемы
                            </label>

                            <input
                                autoFocus
                                value={newProcedureName}
                                onChange={(event) => setNewProcedureName(event.target.value)}
                                style={{
                                    width: '100%',
                                    boxSizing: 'border-box',
                                    padding: 10,
                                    borderRadius: 6,
                                    border: '1px solid #555',
                                    background: '#1b1b1b',
                                    color: '#fff',
                                    fontSize: 14
                                }}
                            />

                            <div
                                style={{
                                    display: 'flex',
                                    justifyContent: 'flex-end',
                                    gap: 10,
                                    marginTop: 20
                                }}
                            >
                                <button
                                    type="button"
                                    onClick={() => setCreateDialogOpen(false)}
                                    disabled={creating}
                                    style={secondaryButton}
                                >
                                    Отмена
                                </button>

                                <button
                                    type="submit"
                                    disabled={creating}
                                    style={{
                                        ...primaryButton,
                                        opacity: creating ? 0.7 : 1
                                    }}
                                >
                                    {creating ? 'Создаю...' : 'Создать'}
                                </button>
                            </div>
                        </form>
                    </div>
                )}

                {/* Окно переименования */}
                {renameTarget && (
                    <div
                        style={{
                            position: 'fixed',
                            inset: 0,
                            zIndex: 1001,
                            background: 'rgba(0, 0, 0, 0.65)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: 20
                        }}
                        onMouseDown={(event) => {
                            if (
                                event.target === event.currentTarget &&
                                !renaming
                            ) {
                                setRenameTarget(null);
                            }
                        }}
                    >
                        <form
                            onSubmit={(event) => {
                                event.preventDefault();
                                void submitRename();
                            }}
                            style={{
                                width: '100%',
                                maxWidth: 420,
                                background: '#252525',
                                border: '1px solid #444',
                                borderRadius: 12,
                                padding: 24,
                                boxShadow: '0 16px 48px rgba(0,0,0,0.4)'
                            }}
                        >
                            <h2 style={{ marginTop: 0 }}>
                                Переименовать схему
                            </h2>

                            <label style={{ display: 'block', marginBottom: 8 }}>
                                Новое название
                            </label>

                            <input
                                autoFocus
                                value={renameName}
                                onChange={(event) => setRenameName(event.target.value)}
                                disabled={renaming}
                                style={{
                                    width: '100%',
                                    boxSizing: 'border-box',
                                    padding: 10,
                                    borderRadius: 6,
                                    border: '1px solid #555',
                                    background: '#1b1b1b',
                                    color: '#fff',
                                    fontSize: 14
                                }}
                            />

                            <div
                                style={{
                                    display: 'flex',
                                    justifyContent: 'flex-end',
                                    gap: 10,
                                    marginTop: 20
                                }}
                            >
                                <button
                                    type="button"
                                    onClick={() => setRenameTarget(null)}
                                    disabled={renaming}
                                    style={secondaryButton}
                                >
                                    Отмена
                                </button>

                                <button
                                    type="submit"
                                    disabled={renaming}
                                    style={{
                                        ...primaryButton,
                                        opacity: renaming ? 0.7 : 1
                                    }}
                                >
                                    {renaming ? 'Сохраняю...' : 'Сохранить'}
                                </button>
                            </div>
                        </form>
                    </div>
                )}

                <section
                    style={{
                        background: '#202020',
                        border: '1px solid #383838',
                        borderRadius: 12,
                        padding: 22
                    }}
                >
                    <div
                        style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            gap: 12,
                            marginBottom: 18
                        }}
                    >
                        <h2 style={{ fontSize: 19, margin: 0 }}>
                            Сохранённые схемы
                        </h2>

                        <button
                            onClick={() => void refreshProcedures()}
                            style={secondaryButton}
                        >
                            Обновить список
                        </button>
                    </div>

                    {loading && (
                        <p style={{ color: '#aaa' }}>
                            Загружаю схемы…
                        </p>
                    )}

                    {error && (
                        <div
                            style={{
                                color: '#ff8b8b',
                                padding: 12,
                                background: '#3a2020',
                                borderRadius: 8
                            }}
                        >
                            {error}

                            <p style={{ marginBottom: 0 }}>
                                Убедись, что backend запущен в отдельном окне командной строки.
                            </p>
                        </div>
                    )}

                    {!loading && !error && procedures.length === 0 && (
                        <div
                            style={{
                                color: '#aaa',
                                padding: '34px 12px',
                                textAlign: 'center'
                            }}
                        >
                            <p style={{ fontSize: 17, color: '#ddd' }}>
                                Пока нет сохранённых схем
                            </p>

                            <p>
                                Нажми «Создать новую схему», чтобы начать работу.
                            </p>
                        </div>
                    )}

                    {!loading && !error && procedures.length > 0 && (
                        <div style={{ display: 'grid', gap: 10 }}>
                            {procedures.map(procedure => (
                                <article
                                    key={procedure.id}
                                    style={{
                                        display: 'flex',
                                        alignItems: 'center',
                                        justifyContent: 'space-between',
                                        gap: 16,
                                        flexWrap: 'wrap',
                                        padding: 16,
                                        background: '#292929',
                                        border: '1px solid #414141',
                                        borderRadius: 9
                                    }}
                                >
                                    <div style={{ minWidth: 180, flex: 1 }}>
                                        <div
                                            style={{
                                                fontSize: 16,
                                                fontWeight: 600
                                            }}
                                        >
                                            {procedure.name}
                                        </div>

                                        <div
                                            style={{
                                                color: '#999',
                                                fontSize: 12,
                                                marginTop: 6
                                            }}
                                        >
                                            ID: {procedure.id} · Создана: {procedure.created_at || 'дата не указана'}
                                        </div>
                                    </div>

                                    <div
                                        style={{
                                            display: 'flex',
                                            gap: 8,
                                            flexWrap: 'wrap'
                                        }}
                                    >
                                        <button
                                            disabled={busyId === procedure.id}
                                            onClick={() => void openProcedure(procedure.id)}
                                            style={primaryButton}
                                        >
                                            {busyId === procedure.id
                                                ? 'Открываю…'
                                                : 'Открыть'}
                                        </button>

                                        <button
                                            type="button"
                                            onClick={() => renameProcedure(procedure)}
                                            style={secondaryButton}
                                        >
                                            Переименовать
                                        </button>

                                        <button
                                            onClick={() => void deleteProcedure(procedure)}
                                            style={dangerButton}
                                        >
                                            Удалить
                                        </button>
                                    </div>
                                </article>
                            ))}
                        </div>
                    )}
                </section>
            </div>
        </main>
    );
}

const primaryButton: React.CSSProperties = {
    padding: '11px 16px',
    border: 0,
    borderRadius: 7,
    background: '#287bd8',
    color: '#fff',
    fontWeight: 600,
    cursor: 'pointer'
};

const secondaryButton: React.CSSProperties = {
    padding: '10px 13px',
    border: '1px solid #555',
    borderRadius: 7,
    background: '#333',
    color: '#eee',
    cursor: 'pointer'
};

const dangerButton: React.CSSProperties = {
    padding: '10px 13px',
    border: '1px solid #784040',
    borderRadius: 7,
    background: '#472727',
    color: '#ffdada',
    cursor: 'pointer'
};
