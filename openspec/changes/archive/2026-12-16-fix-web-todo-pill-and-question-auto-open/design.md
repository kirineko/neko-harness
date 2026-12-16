# Design

## Context

See `proposal.md` for motivation and scope. Two Web client components are involved:

1. `packages/web/src/client/components/todo-panel.tsx`: renders each todo row as a flex item (`items-start`, `text-sm`, where `styles.css` defines `--text-sm: 0.8125rem` / `line-height: 1.5` = `19.5px`) with a status pill (`text-xs`, where `--text-xs: 0.75rem` / `line-height: 1.4` = `16.8px`). Because the pill inherits `1.4` line-height and adds `py-0.5` (`4px`), `border` (`2px`), and `mt-0.5` (`2px`), its box spans `y = 2px..24.8px` (height `22.8px`, center `13.4px`), exceeding the `19.5px` first-line box (center `9.75px`) and sitting visually low.
2. `packages/web/src/client/components/composer.tsx` & `packages/web/src/client/components/question-card.tsx`: `SessionQuestions` decides initial fold state once per `(sessionId, id, version)` key using `!composerEngaged(sessionId) && !otherPanelBusy(app.view)`. Currently `composerEngaged` returns `true` whenever `document.activeElement` is `<textarea data-composer-input>`, even when the draft is empty. In normal use, sending a prompt via Enter leaves focus in the empty textarea, and settling a previous question explicitly calls `focusComposer()` on unmount, causing almost every incoming `ask_user` prompt to initialize as `"folded"`.

## Goals / Non-Goals

**Goals:**
- Reduce the Todo status pill height to fit within the `19.5px` first line of `text-sm` while preserving the global `text-xs` typography token and `items-start` alignment for multi-line items.
- Make `composerEngaged(sessionId)` reflect actual active editing (non-empty text draft, attachments, or active IME composition) rather than bare textarea focus, while preserving non-focus-stealing auto-open behavior in `QuestionCard`.
- Add regression tests covering both behaviors in `todo-panel.test.tsx` and `question-card.test.tsx`.

**Non-Goals:**
- Changing global typography tokens in `styles.css` or introducing off-scale pixel font sizes (e.g., `text-[11px]`).
- Changing `QuestionCard` focus rules (auto-open must continue to leave `document.activeElement` untouched; explicit "打开问题" / locate actions continue to focus the recommended option).
- Modifying multi-question pagination folding behavior, TUI, mobile, or gateway protocol.

## Decisions

### 1. Todo Status Pill Geometry (`todo-panel.tsx`)

- **Decision**: Keep `li` as `flex min-w-0 items-start gap-2 text-sm`. Update the status pill classes from `mt-0.5 ... px-2 py-0.5 text-xs` to `mt-px ... px-1.5 py-0.5 text-xs leading-none` and icon size from `12` to `11`.
- **Rationale**:
  - With `leading-none`, the `12px` pill text box is `12px` tall; adding `py-0.5` (`4px`) and `border` (`2px`) yields an `18px` pill (strictly under the `19.5px` first-line box).
  - Replacing `mt-0.5` (`2px`) with `mt-px` (`1px`) places the pill at `y = 1px..19px` (vertical center `10px` vs text first-line center `9.75px`, sub-pixel aligned within `0.25px`) and keeps comfortable breathing room between stacked rows.
  - Preserves `--text-xs` from `styles.css` and keeps multi-line wrapped todos anchored to the first line via `items-start`.
- **Alternatives considered**:
  - Using `items-center` on `<li>`: breaks multi-line wrapped todo items by vertically centering the badge against all wrapped lines.
  - Using `text-[11px]`: violates the repository's typography ladder comment in `styles.css` ("组件只引用档位，不写一次性 px").

### 2. Active-Editing Detection in `composerEngaged` (`composer.tsx`)

- **Decision**: Track active IME composition per session in a module-level `Set<string>` (`composingSessions`), adding `props.sessionId` on `onCompositionStart` and deleting it on `onCompositionEnd`, `onBlur`, and effect cleanup on unmount or `sessionId` change. Update `composerEngaged(sessionId)` to return `true` if and only if:
  1. `draft` has `draft.text.trim() !== ""` or `draft.files.length > 0`, OR
  2. `composingSessions.has(sessionId)`.
- **Rationale**:
  - Directly resolves both common false-positive fold paths: focus left on an empty textarea after pressing Enter to send, and focus returned to an empty textarea by `QuestionCard` unmount cleanup (`focusComposer()`).
  - Still protects users genuinely mid-input (including IME pre-commit composition before the first committed character updates `draft.text`).
  - Because `QuestionCard` auto-open never moves focus (only `questionUi.open` requests focus), expanding the card while focus remains in an empty composer does not steal focus or disrupt typing.
- **Alternatives considered**:
  - Blurring the textarea after sending a message or settling a question: degrades keyboard ergonomics (prevents immediately typing a queued message or using ArrowUp for input history).
  - Tracking "keystroke since last submit": brittle across focus transitions (e.g., `focusComposer()` after settling a question) and unnecessary when draft/attachments/IME state already captures active editing accurately.

## Risks / Trade-offs

- [IME `compositionend` skipped when browser blurs or component unmounts mid-composition] → Clear `sessionId` from `composingSessions` in `onBlur` and in a `useEffect` cleanup keyed on `props.sessionId` so the set can never become permanently stuck.
- [User intentionally clicked into an empty composer moments before a question arrives, before typing the first character] → Card auto-expands above the composer without stealing focus; the user can still type directly into the composer as normal, or click fold if desired.
