# EPlaner RC1 — Frontend

Этот архив содержит Frontend из EPlaner RC1 для добавления в репозиторий `Lictwin/EPlanerVisual`.

## Состав

- `src/` — React/TypeScript интерфейс, редактор, компоненты, Zustand store, стили и frontend unit-тесты.
- `public/` — статические ресурсы.
- `e2e/` — Playwright E2E-сценарии интерфейса.
- Корневые конфигурации Vite, TypeScript, ESLint, Vitest и Playwright.
- `package.json` и `package-lock.json` — согласованные манифест и lock-файл исходного RC1.

Backend, SQLite-база данных, `node_modules` и сборочные каталоги в этот архив не включены.

## Как добавить в существующий репозиторий

1. Прими приглашение Collaborator к `Lictwin/EPlanerVisual` (если его прислал владелец репозитория).
2. На своём компьютере клонируй репозиторий:

   ```cmd
   git clone https://github.com/Lictwin/EPlanerVisual.git
   cd EPlanerVisual
   ```

3. Проверь, есть ли в репозитории папка `frontend`. Если она уже есть, сначала сохрани её резервную копию и согласуй замену с владельцем/автором существующей версии. Не удаляй и не перезаписывай её вслепую.
4. Создай или обнови папку `frontend` содержимым папки `frontend` из этого архива. То есть в репозитории должны получиться `frontend/src`, `frontend/public`, `frontend/package.json` и остальные файлы конфигурации. Не копируй содержимое поверх корня репозитория: это отдельный frontend-проект.
5. Настрой автора коммита на своём компьютере (используй имя и email, привязанный к твоему GitHub):

   ```cmd
   git config user.name "ТВОЁ ИМЯ"
   git config user.email "ТВОЙ_GITHUB_EMAIL"
   ```

6. Добавь только Frontend и создай коммит:

   ```cmd
   git add frontend
   git status
   git commit -m "Add frontend implementation"
   ```

   Перед коммитом проверь, что в списке только файлы `frontend/`.

7. Перед отправкой получи актуальные изменения и отправь свою ветку. Если работа идёт прямо в `main`, сначала выполни `git pull --rebase origin main`, разреши возможные конфликты и затем:

   ```cmd
   git push origin main
   ```

   Если владелец попросил работать через отдельную ветку и Pull Request, следуй этому процессу вместо отправки в `main`.

## Локальная установка Frontend

Открой CMD внутри `frontend` и выполни:

```cmd
npm install
npm run dev -- --host 127.0.0.1
```

Для проверки:

```cmd
npm run build
npm test
npm run lint
```

E2E-тесты требуют доступного backend на `http://localhost:3001`:

```cmd
npm run test:e2e
```

Примечание: корневой `package.json` взят из полного RC1, поэтому некоторые скрипты полного приложения могут ссылаться на отсутствующий в этом архиве `backend/`. Для frontend используйте `dev`, `build`, `lint`, `test` и `test:e2e`.
