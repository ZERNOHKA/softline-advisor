import type {
  Candidate,
  Comparison,
} from "../../../packages/agent/contracts.js";
import { evidenceValue, labelFor } from "./presentation";
import {
  eligibility,
  importantAttribute,
  priceText,
  type ProductView,
} from "./product-presentation";

export function ComparisonTable({
  comparison,
  products,
  evaluations,
}: {
  comparison: Comparison;
  products: ProductView[];
  evaluations: Candidate[];
}) {
  const compared = comparison.offerIds.map((id) =>
    products.find((p) => p.id === id),
  );
  const primaryFields = [
    "price",
    "param:Редакция",
    "param:Срок действия",
    "param:Тип лицензии",
    "available",
  ];
  const rows = [
    ...primaryFields.map(
      (field) =>
        comparison.rows.find((row) => row.field === field) ?? {
          field,
          cells: [],
        },
    ),
    ...comparison.rows
      .filter(
        (row) =>
          !primaryFields.includes(row.field) &&
          row.field.startsWith("param:") &&
          importantAttribute.test(row.field) &&
          row.cells.some((cell) => cell.status === "CONFIRMED"),
      )
      .slice(0, 6),
  ];
  return (
    <section className="result-section comparison-section">
      <h3>Сравнение предложений</h3>
      <div
        className="table-scroll"
        role="region"
        aria-label="Таблица сравнения"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Параметр</th>
              {comparison.offerIds.map((id, index) => (
                <th key={id} scope="col">
                  {compared[index]?.name ?? "Предложение " + id}
                  <small>ID {id}</small>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const cells = comparison.offerIds.map((id, index) => {
                const cell = row.cells.find((c) => c.offerId === id);
                const product = compared[index];
                if (row.field === "price" && product) return priceText(product);
                return cell?.status === "CONFIRMED"
                  ? [
                      ...new Set(
                        cell.evidence
                          .filter((item) => item.status === "CONFIRMED")
                          .map(evidenceValue),
                      ),
                    ].join(" · ") || "Не указано"
                  : "Не указано";
              });
              const different =
                new Set(
                  cells.filter(
                    (value) =>
                      ![
                        "Не указано",
                        "Цена по запросу",
                        "Цена требует уточнения",
                      ].includes(value),
                  ),
                ).size > 1;
              return (
                <tr
                  key={row.field}
                  className={different ? "difference" : undefined}
                >
                  <th scope="row">{labelFor(row.field)}</th>
                  {cells.map((value, i) => (
                    <td key={comparison.offerIds[i]}>{value}</td>
                  ))}
                </tr>
              );
            })}
            <tr>
              <th scope="row">Соответствие</th>
              {comparison.offerIds.map((id) => {
                const candidate = evaluations.find(
                  (entry) => entry.product.id === id,
                );
                return (
                  <td key={id}>
                    {candidate ? eligibility[candidate.status] : "Не проверено"}
                  </td>
                );
              })}
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}
