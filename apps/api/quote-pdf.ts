import { existsSync } from "node:fs";
import { join } from "node:path";
import PDFDocument from "pdfkit";
import type { Quote } from "../../packages/agent/contracts.js";

const ink = "#251F23";
const wine = "#801A35";
const line = "#D6D1D2";
const unknown = "Уточняется";
const title =
  "Черновик коммерческого предложения. Требуется проверка менеджером";
const money = (value: number, code: string) =>
  new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(
    value / 100,
  ) +
  " " +
  (code === "RUR" ? "RUB" : code);

function fontPath() {
  if (process.env.QUOTE_PDF_FONT?.trim())
    return process.env.QUOTE_PDF_FONT.trim();
  return [
    join(process.env.WINDIR ?? "C:/Windows", "Fonts", "arial.ttf"),
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
    "/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf",
  ].find(existsSync);
}
function catalogLink(raw: string | null) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" &&
      url.hostname === "store.softline.ru" &&
      !url.username &&
      !url.password &&
      !url.port
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function renderQuotePdf(
  quote: Quote,
  customer?: string,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const font = fontPath();
    if (!font) throw new Error("Cyrillic TrueType font not installed");
    const doc = new PDFDocument({
      size: "A4",
      margin: 42,
      bufferPages: true,
      info: { Title: title, Author: "Softline Advisor" },
    });
    const bytes: Buffer[] = [];
    doc.on("data", (buffer: Buffer) => bytes.push(buffer));
    doc.once("end", () => resolve(Buffer.concat(bytes)));
    doc.once("error", reject);
    try {
      doc.font(font);
      const x = 42;
      const width = doc.page.width - 84;
      const bodyEnd = doc.page.height - 74;
      const bodySize = 9.5;
      const skuWidth = 88;
      const priceWidth = 79;
      // Leave room for both cell margins and the full label in the selected font.
      const pendingWidth = Math.max(
        64,
        Math.ceil(doc.fontSize(bodySize).widthOfString(unknown)) + 12,
      );
      const widths = [
        skuWidth,
        width - skuWidth - priceWidth - 3 * pendingWidth,
        pendingWidth,
        priceWidth,
        pendingWidth,
        pendingWidth,
      ];
      const headers = [
        "Артикул",
        "Наименование",
        "Кол-во",
        "Цена за ед.",
        "Сумма",
        "НДС",
      ];
      let y = 42;
      const print = (value: string, size = 10, fill = ink) => {
        doc.fontSize(size).fillColor(fill).text(value, x, y, { width });
        y = doc.y + 6;
      };
      function row(cells: string[], head = false) {
        doc.fontSize(head ? 9 : bodySize);
        const height = Math.max(
          18,
          ...cells.map(
            (value, i) =>
              doc.heightOfString(value, { width: widths[i]! - 10 }) + 11,
          ),
        );
        let left = x;
        for (const [i, value] of cells.entries()) {
          const w = widths[i]!;
          if (head) doc.rect(left, y, w, height).fill("#F7EEF1");
          doc.rect(left, y, w, height).lineWidth(0.55).stroke(line);
          doc.fillColor(ink).text(value, left + 5, y + 5, { width: w - 10 });
          left += w;
        }
        y += height;
      }
      function newTablePage() {
        doc.addPage();
        y = 42;
        print("Позиции черновика · продолжение", 13, wine);
        row(headers, true);
      }
      print("Softline Advisor", 12, wine);
      print(title, 17);
      const date =
        quote.createdAt && Number.isFinite(Date.parse(quote.createdAt))
          ? new Intl.DateTimeFormat("ru-RU").format(new Date(quote.createdAt))
          : "Не зафиксирована";
      print("Номер черновика: " + quote.proposalId);
      print("Дата формирования: " + date);
      print("Заказчик: " + (customer || "Не указан"));
      y += 8;
      row(headers, true);
      for (const offer of quote.lines) {
        const chars = Array.from(offer.name);
        let alreadyPrinted = false;
        while (chars.length) {
          if (bodyEnd - y < 85) newTablePage();
          doc.fontSize(bodySize);
          const room = bodyEnd - y - 15;
          let size = chars.length;
          while (
            size > 1 &&
            doc.heightOfString(chars.slice(0, size).join(""), {
              width: widths[1]! - 10,
            }) > room
          )
            size = Math.floor(size / 2);
          if (size < chars.length) {
            for (let i = size - 1; i > size * 0.7; i--)
              if (/\s/u.test(chars[i] ?? "")) {
                size = i + 1;
                break;
              }
          }
          const part = chars.splice(0, size).join("");
          row(
            alreadyPrinted
              ? ["", part, "", "", "", ""]
              : [
                  offer.sku ?? "Не указан",
                  part,
                  unknown,
                  money(offer.unitPriceMinor, offer.currency),
                  unknown,
                  unknown,
                ],
          );
          alreadyPrinted = true;
        }
      }
      if (y + 200 > bodyEnd) {
        doc.addPage();
        y = 42;
      } else y += 18;
      print("Условия и источники", 13, wine);
      for (const label of [
        "Итоговая сумма",
        "НДС",
        "Условия оплаты",
        "Срок поставки",
        "Срок действия предложения",
      ])
        print(label + ": " + unknown);
      for (const offer of quote.lines) {
        const url = catalogLink(offer.source.url);
        const source =
          "Снимок каталога" +
          (offer.source.sourceDate
            ? " от " + offer.source.sourceDate.slice(0, 10)
            : "");
        const label = "ID " + offer.offerId + " · " + source;
        doc
          .fontSize(9)
          .fillColor(url ? wine : ink)
          .text(label, x, y, {
            width,
            ...(url ? { link: url, underline: true } : {}),
          });
        y = doc.y + 6;
      }
      const pages = doc.bufferedPageRange();
      for (let i = pages.start; i < pages.start + pages.count; i++) {
        doc.switchToPage(i);
        doc
          .fontSize(8)
          .fillColor("#625C62")
          .text(
            "Конкурсный прототип · " + (i + 1) + " / " + pages.count,
            x,
            doc.page.height - 55,
            { width, align: "right", lineBreak: false },
          );
      }
      doc.end();
    } catch (e) {
      doc.destroy();
      reject(e);
    }
  });
}
