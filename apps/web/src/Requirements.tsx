import type { State } from "../../../packages/agent/contracts.js";
import { labelFor, presentValue } from "./presentation";

export function Requirements({ state }: { state: State }) {
  const fields = Object.entries(state.fields).flatMap(([key, field]) => {
    const label = labelFor(key);
    return label ? [{ key, label, field }] : [];
  });
  if (!fields.length) return null;
  return (
    <section className="result-section">
      <h3>Требования</h3>
      <dl className="requirements">
        {fields.map(({ key, label, field }) => {
          const status = {
            CLIENT: "Указано вами",
            CATALOG: "По каталогу",
            DOCUMENT: "По документу",
            ASSUMED: "Нужно подтвердить",
            UNKNOWN: "Неизвестно",
            CONFLICT: "Противоречие",
          }[field.origin];
          return (
            <div key={key}>
              <dt>{label}</dt>
              <dd>
                {field.value != null &&
                  (key === "category" && typeof field.value === "string"
                    ? (state.last?.products.find(
                        (p) => p.categoryId === field.value,
                      )?.categoryName ?? "Указана в каталоге")
                    : presentValue(
                        field.value,
                        key,
                        state.fields.currency?.value ?? undefined,
                      ))}
                <small
                  className={field.origin === "CONFLICT" ? "danger" : "muted"}
                >
                  {status}
                </small>
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}
