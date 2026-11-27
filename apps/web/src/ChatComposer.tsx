import { Send } from "lucide-react";
import type { FormEvent, KeyboardEvent, RefObject } from "react";

export function ChatComposer({
  demo,
  allowDemoFollowUp,
  allowHandoff,
  active,
  draft,
  inputRef,
  submit,
  onKey,
  onChange,
  onDemoFollowUp,
  onHandoff,
}: {
  demo: boolean;
  allowDemoFollowUp: boolean;
  allowHandoff: boolean;
  active: boolean;
  draft: string;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  submit: (event: FormEvent<HTMLFormElement>) => void;
  onKey: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onChange: (value: string) => void;
  onDemoFollowUp: () => void;
  onHandoff: () => void;
}) {
  return (
    <form className="composer" onSubmit={submit}>
      {demo ? (
        <div className="demo-notice">
          <span id="demo-data-notice">
            Синтетический каталог. Не вводите персональные данные.
          </span>
          {allowDemoFollowUp ? (
            <button
              type="button"
              className="button text-button"
              disabled={active}
              onClick={onDemoFollowUp}
            >
              Уточнить: только рабочие станции
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="composer-row">
        <textarea
          ref={inputRef}
          id="message-input"
          aria-label="Сообщение консультанту"
          aria-describedby={demo ? "demo-data-notice" : undefined}
          rows={1}
          value={draft}
          readOnly={active}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKey}
          maxLength={2000}
          placeholder="Введите сообщение…"
        />
        <button
          className="button primary send"
          type="submit"
          disabled={active || !draft.trim()}
        >
          <Send size={18} aria-hidden />
          <span>Отправить</span>
        </button>
      </div>
      <div className="composer-hint">
        <span>
          <kbd>Enter</kbd> — отправить · <kbd>Shift + Enter</kbd> — новая строка
        </span>
        {allowHandoff ? (
          <button
            type="button"
            className="button text-button"
            disabled={active}
            onClick={onHandoff}
          >
            К специалисту
          </button>
        ) : null}
      </div>
    </form>
  );
}
