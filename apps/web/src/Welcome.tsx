import {
  ArrowDownRight,
  Layers,
  MessagesSquare,
  Scale,
  Search,
  ShoppingCart,
} from "lucide-react";
import {
  demoBusiness,
  demoKnown,
  demoCompare,
} from "../../../packages/agent/demo-scenarios.js";

const suggestions = [
  {
    title: "Найти продукт",
    detail: "Посмотреть предложения по артикулу",
    text: "Найдите L16-02SWS701. Какие предложения у этого артикула?",
    icon: Search,
  },
  {
    title: "Подобрать решение",
    detail: "Подобрать защиту для 35 рабочих станций",
    text: demoBusiness,
    icon: Layers,
  },
  {
    title: "Сравнить продукты",
    detail: "Проверить две редакции по цене и условиям",
    text: "Сравните карточки ID 52446 и ID 52447 по цене и редакции.",
    icon: Scale,
  },
  {
    title: "Условия покупки",
    detail: "Узнать об оплате и доставке лицензии",
    text: "Как юридическому лицу оплатить заказ и как доставят электронную лицензию в Softline Store?",
    icon: ShoppingCart,
  },
];

const catalogSuggestions = [
  { ...suggestions[0]!, text: demoKnown },
  { ...suggestions[2]!, text: demoCompare },
];

const demoSuggestions = [...catalogSuggestions, suggestions[1]!];

export function Welcome({
  disabled,
  send,
  demo,
  modelReady,
}: {
  disabled: boolean;
  send: (text: string) => void;
  demo: boolean;
  modelReady: boolean;
}) {
  const examples = !demo
    ? suggestions
    : modelReady
      ? demoSuggestions
      : catalogSuggestions;
  return (
    <div className="welcome">
      <div className="welcome-icon">
        <MessagesSquare size={36} strokeWidth={1.5} aria-hidden />
      </div>
      <h2>Чем помочь?</h2>
      <p>
        {demo
          ? "Выберите пример или введите артикул DEMO-DOCS-01."
          : "Найдите продукт или опишите задачу своими словами."}
      </p>
      <div className="suggestions">
        {examples.map(({ title, detail, text, icon: Icon }) => (
          <button
            key={title}
            disabled={disabled}
            className="suggestion"
            onClick={() => send(text)}
          >
            <span className="suggestion-icon">
              <Icon size={22} strokeWidth={1.7} aria-hidden />
            </span>
            <span>
              <strong>{title}</strong>
              <small>{detail}</small>
            </span>
            <ArrowDownRight
              className="suggestion-arrow"
              size={16}
              aria-hidden
            />
          </button>
        ))}
      </div>
    </div>
  );
}
