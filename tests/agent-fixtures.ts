import { interpretation, type State } from "../packages/agent/contracts.js";
import type { Provider } from "../packages/agent/provider.js";

export type Script = (text: string, state: State) => unknown;
export class TestProvider implements Provider {
  readonly mode = "test";
  calls = 0;
  constructor(private readonly script: Script) {}
  async interpret(text: string, state: State) {
    this.calls++;
    return {
      value: interpretation.parse(this.script(text, state)),
      attempts: 1,
      inputTokens: 10,
      outputTokens: 10,
    };
  }
}
export const find = (q: string) => ({ tool: "search_products", args: { q } });
export const get = (id: string) => ({ tool: "get_product", args: { id } });
export const plans: Record<string, unknown> = {
  A01: {
    primary: "PRICE_REQUEST",
    set: { vendor: "«Лаборатория Касперского»" },
  },
  A02: { primary: "PRODUCT_LOOKUP", set: { sku: "L16-02SWS701" } },
  A03: {
    primary: "AVAILABILITY_REQUEST",
    set: { product: "Kaspersyk" },
    tools: [find("Kaspersyk")],
  },
  A04: {
    primary: "PRODUCT_COMPARISON",
    secondary: ["PRODUCT_QUESTION"],
    set: { product: "Spire.Doc" },
    tools: [
      find("e-iceblue Spire.Doc (подписка), Версия Standard Edition Developer"),
      find(
        "e-iceblue Spire.Doc (подписка), Версия Professional Edition Developer",
      ),
    ],
  },
  A05: {
    primary: "LICENSE_RENEWAL",
    secondary: ["PRODUCT_LOOKUP"],
    set: { product: "Kaspersky", licensing: "renewal" },
    tools: [find("Kaspersky")],
  },
  A06: {
    primary: "AVAILABILITY_REQUEST",
    set: { product: "архив ЭТЛАС", users: 50 },
    tools: [find("ЭТЛАС архив 50 пользователей")],
  },
  A07: {
    primary: "PRODUCT_RECOMMENDATION",
    secondary: ["LICENSE_RENEWAL", "PRICE_REQUEST"],
    set: {
      product: "Kaspersky",
      licensing: "renewal",
      budgetMinor: 10000000,
      currency: "RUB",
    },
    tools: [find("Kaspersky")],
  },
  A08: {
    primary: "PRODUCT_RECOMMENDATION",
    secondary: ["PRODUCT_QUESTION"],
    set: {
      purpose: "защита почты и файлов",
      employees: 50,
      required: [
        { name: "Защита почтовых серверов", value: "да" },
        { name: "Защита файловых серверов", value: "да" },
        { name: "Страна происхождения", value: "Россия" },
      ],
    },
    tools: [
      {
        tool: "search_categories",
        args: { q: "Security для почтовых серверов" },
      },
      find("антивирус файловых серверов"),
      find("почтовых серверов"),
    ],
    wording: "helpful",
  },
  A09: { primary: "PRODUCT_LOOKUP", set: { product: "qzxunlistedproduct" } },
  A10: {
    primary: "LICENSE_RENEWAL",
    secondary: ["QUOTE_REQUEST"],
    conflicts: ["licensing"],
    unknown: ["version"],
  },
};
