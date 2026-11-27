"""Build the public demo snapshot from six invented offers."""
import sqlite3
from xml.etree.ElementTree import Element, SubElement, tostring

from feed import ROOT
from import_catalog import import_feed


DEST = ROOT / "data/processed/demo"
DATE = "2026-11-27 00:00"
DOCUMENTS = { "Тип лицензии": "Полная версия", "Тип поставки": "электронная" }
ENDPOINT = {
    "Операционная система": "Windows 11",
    "К-во устройств до": "50",
    "Тип лицензии": "Полная версия",
}
OFFERS = [
    ("910001", "DEMO-DOCS-01", "Глосса Документы Стандарт", "710", True, "4200",
     {**DOCUMENTS, "Редакция": "Стандарт", "Срок действия": "12 мес."}),
    ("910002", "DEMO-DOCS-01", "Глосса Документы Проф", "710", True, "5750",
     {**DOCUMENTS, "Редакция": "Проф", "Срок действия": "12 мес."}),
    ("910011", "DEMO-SEC-01", "Искра Endpoint Security для рабочих станций Стандарт", "721", True, "1100",
     {**ENDPOINT, "Редакция": "Стандарт", "Срок действия": "12 мес."}),
    ("910012", "DEMO-SEC-02", "Искра Endpoint Security для рабочих станций Проф", "721", True, "1450",
     {**ENDPOINT, "Редакция": "Проф", "Срок действия": "12 мес.", "К-во устройств до": "100"}),
    ("910013", "DEMO-SEC-03", "Искра Endpoint Security для рабочих станций продление", "721", True, "900",
     {**ENDPOINT, "Тип лицензии": "Продление"}),
    ("910014", "DEMO-SERVER-01", "Искра File Server Security", "722", False, "0",
     {"Назначение": "Защита файлового сервера"}),
]


def main():
    DEST.mkdir(parents=True, exist_ok=True)
    feed = Element("yml_catalog", date=DATE)
    shop = SubElement(feed, "shop")
    currencies = SubElement(shop, "currencies")
    SubElement(currencies, "currency", id="RUR", rate="1")
    categories = SubElement(shop, "categories")
    SubElement(categories, "category", id="710").text = "Офисные программы"
    SubElement(categories, "category", id="720").text = "Антивирусы для организаций"
    SubElement(categories, "category", id="721", parentId="720").text = "Защита рабочих станций"
    SubElement(categories, "category", id="722", parentId="720").text = "Защита файловых серверов"
    offers = SubElement(shop, "offers")
    for ident, sku, name, category, available, price, attrs in OFFERS:
        offer = SubElement(offers, "offer", id=ident, available=str(available).lower())
        for tag, value in (
            ("name", name), ("vendorCode", sku), ("vendor", "Учебный каталог"),
            ("categoryId", category), ("currencyId", "RUR"), ("price", price),
            ("description", "Синтетическая карточка для демонстрации."),
        ):
            SubElement(offer, tag).text = value
        for key, value in attrs.items():
            SubElement(offer, "param", name=key).text = value
    source = DEST / "synthetic-demo.xml"
    source.write_bytes(tostring(feed, encoding="utf-8", xml_declaration=True))
    db = DEST / "catalog.sqlite"
    result = import_feed(source, db)
    connection = sqlite3.connect(db)
    try:
        connection.execute("PRAGMA journal_mode=DELETE").fetchone()
    finally:
        connection.close()
    print(f"Synthetic offers: {result['offers']}, SHA-256: {result['sha256']}")


if __name__ == "__main__":
    main()
