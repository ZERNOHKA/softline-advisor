"""Stream one YML record at a time. Expat never opens system identifiers."""
from pathlib import Path
from xml.etree.ElementTree import TreeBuilder
from xml.parsers import expat
import hashlib
import html
import json
import re
import unicodedata

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_DB = ROOT / "data/processed/catalog.sqlite"
UNKNOWN = "другое или отсутствует"
RECORDS = {
    ("yml_catalog",): "catalog",
    ("yml_catalog", "shop", "currencies", "currency"): "currency",
    ("yml_catalog", "shop", "categories", "category"): "category",
    ("yml_catalog", "shop", "offers", "offer"): "offer",
}
TAG = re.compile(r"<(?:/?[a-zA-Z][\w:-]*\b[^>]*|!--.*?--)>", re.S)
SEPARATOR = re.compile(r"[\W_]+")
MONEY = re.compile(r"^([0-9]{1,13})(?:[.]([0-9]{1,2}))?$")


def normalize(value):
    value = unicodedata.normalize("NFKC", value or "").lower().replace("ё", "е")
    return SEPARATOR.sub(" ", value).strip()


def plain(value):
    return html.unescape(TAG.sub(" ", value or ""))


def minor(value):
    if value is None or not value.strip():
        return None
    match = MONEY.fullmatch(value.strip())
    if not match:
        raise ValueError("invalid_money")
    return int(match[1]) * 100 + int((match[2] or "").ljust(2, "0"))


def json_text(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def fields(element):
    return {c.tag: c.text for c in element if c.tag != "param"}


def params(element):
    return [(c.get("name", ""), c.text) for c in element.findall("param")]


def stream(path, visitor):
    parser = expat.ParserCreate()
    parser.SetParamEntityParsing(expat.XML_PARAM_ENTITY_PARSING_NEVER)
    stack = []
    builder = None
    holder = None
    seen = set()
    digest = hashlib.sha256()

    def reject(*_):
        raise ValueError("entity_declarations_forbidden")

    def doctype(name, system, public, subset):
        if subset or name != "yml_catalog":
            raise ValueError("unsupported_doctype")

    def start(tag, attrs):
        nonlocal builder, holder
        stack.append(tag)
        current = tuple(stack)
        if len(stack) == 1:
            if tag != "yml_catalog":
                raise ValueError("unexpected_root")
            visitor("catalog", dict(attrs))
            return
        if current in {("yml_catalog", "shop"), ("yml_catalog", "shop", "offers"),
                       ("yml_catalog", "shop", "categories"), ("yml_catalog", "shop", "currencies")}:
            if current in seen:
                raise ValueError("duplicate_container")
            seen.add(current)
        if len(stack) == 4 and current[:3] in seen and current not in RECORDS:
            raise ValueError("unknown_record_element")
        if current in RECORDS:
            builder, holder = TreeBuilder(), current
        if builder is not None:
            builder.start(tag, attrs)

    def end(tag):
        nonlocal builder, holder
        if builder is not None:
            builder.end(tag)
            if len(stack) == len(holder):
                visitor(RECORDS[holder], builder.close())
                builder = holder = None
        stack.pop()

    parser.StartDoctypeDeclHandler = doctype
    parser.EntityDeclHandler = reject
    parser.ExternalEntityRefHandler = reject
    parser.StartElementHandler = start
    parser.EndElementHandler = end
    parser.CharacterDataHandler = lambda text: builder.data(text) if builder is not None else None
    with Path(path).open("rb") as source:
        while block := source.read(256 * 1024):
            digest.update(block)
            parser.Parse(block, False)
        parser.Parse(b"", True)
    if ("yml_catalog", "shop", "offers") not in seen:
        raise ValueError("missing_offers")
    return digest.hexdigest()
