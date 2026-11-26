"""Aggregate source quality without logging free text, support URLs or identifiers."""
import argparse
from collections import Counter, defaultdict
import hashlib
import json
from pathlib import Path
import re
from zipfile import ZipFile
from feed import ROOT, TAG, UNKNOWN, fields, minor, normalize, params, stream

MAIL = re.compile(r"[\w.+-]+@[\w.-]+\.[a-zа-я]{2,}", re.I)
PHONE = re.compile(r"(?<!\w)(?:\+7|8)\s*[(]?\d{3}[)]?[\s-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}(?!\d)")
ROW = re.compile(r"^#(\d+)\s+\[([^]]*)\]\s+\[([^]]*)\]\s*(.*)$")
INTENTS = {
    "renewal": "продл", "new_license": "новую лицен|новая лицен|впервые",
    "quantity": "пользовател|устройств|сотрудник|рабочих мест|компьютер",
    "alternatives": "аналог|альтернатив|замен", "budget_price": "бюджет|стоимост|цен[ауые]|сколько стоит",
    "edition": "редакци|верси", "article": "артикул", "availability": "наличии|доступен|доступн",
}
CATEGORIES = {"Просто цена конкретного товара","Прочее (покупка)","Счет / КП как документ (с реквизитами)",
              "Конфигурация / спецификация","Доступность вендора (можно ли купить)",
              "Физлицо / самозанятый / срок","Скидки / льготы / спецусловия","Госзакупки / процедуры",
              "Follow-up / не дозвонился"}


def support(path, split_path=None):
    counts = Counter()
    labels, dev_intents, slices = Counter(), Counter(), Counter()
    ids, messages = set(), set()
    partitions = {"dev": [], "holdout": []}
    with ZipFile(path) as archive:
        for member in archive.infolist():
            counts["files"] += 1
            for line in archive.read(member).decode("utf-8-sig").splitlines():
                if not line.strip():
                    continue
                m = ROW.fullmatch(line)
                if not m:
                    counts["malformed"] += 1
                    continue
                ticket, label, url, body = m.groups()
                counts["rows"] += 1
                ids.add(ticket)
                key = hashlib.sha256(normalize(body).encode()).digest()
                messages.add(key)
                part = "holdout" if int.from_bytes(key[:4], "big") % 5 == 0 else "dev"
                slices[part] += 1
                partitions[part].append(key.hex())
                labels[label if label in CATEGORIES else "other"] += 1
                counts["with_url"] += bool(url.strip())
                counts["with_text"] += bool(body.strip())
                counts["email_like"] += bool(MAIL.search(body))
                counts["phone_like"] += bool(PHONE.search(body))
                for token in ("[email]", "[тел]", "[номер]", "меня зовут"):
                    counts[token] += token in body.lower()
                counts["inn_like"] += bool(re.search(r"(?i)инн\D{0,8}\d{10}(?:\d\d)?\b", body))
                if part == "dev":
                    for intent, pattern in INTENTS.items():
                        dev_intents[intent] += bool(re.search(pattern, body, re.I))
    if split_path:
        split_path.parent.mkdir(parents=True,exist_ok=True)
        split_path.write_text(json.dumps(partitions,indent=2),encoding="utf-8")
    return dict(counts=counts, unique_ids=len(ids), unique_normalized_messages=len(messages),
                categories=labels, partition=slices, dev_intent_indicators=dev_intents)


def catalog(path):
    count, tags, present, attr_names, attr_shapes = (Counter() for _ in range(5))
    nonempty, available, currencies, money, used_categories, skus, names, vendors = (Counter() for _ in range(8))
    groups, ids, nodes = Counter(), set(), {}
    attrs, values = Counter(), defaultdict(Counter)
    child_attributes = Counter()
    meta, rates = {}, {}
    positive = Counter()
    def visit(kind, element):
        count[kind] += 1
        if kind == "catalog":
            meta.update(element)
        elif kind == "currency":
            rates[element.get("id")] = element.get("rate")
        elif kind == "category":
            key = element.get("id")
            count["duplicate_category_ids"] += key in nodes
            nodes[key] = element.get("parentId")
        elif kind == "offer":
            f = fields(element)
            for c in element:
                child_attributes.update((c.tag+"@"+a for a in c.attrib))
            payload=[*element.attrib.values(), *(c.text or "" for c in element),
                     *(v for c in element for v in c.attrib.values())]
            count["offer_email_like"] += any("@" in v and MAIL.search(v) for v in payload)
            count["offer_phone_like"] += any(("8" in v or "+7" in v) and PHONE.search(v) for v in payload)
            tags.update(c.tag for c in element)
            present.update(set(c.tag for c in element))
            nonempty.update(k for k,v in f.items() if v and v.strip())
            attrs.update(element.attrib.keys())
            key = element.get("id")
            count["missing_id"] += not bool(key and key.strip())
            if key:
                ids.add(key)
            vendor, sku, name = (f.get(k) for k in ("vendor","vendorCode","name"))
            if vendor: vendors[vendor] += 1
            if sku: skus[sku] += 1
            if name: names[name] += 1
            group = element.get("group_id")
            if group: groups[group] += 1
            if group in nodes and nodes[group] == f.get("categoryId"):
                count["group_is_direct_child"] += 1
            count["group_field_mismatch"] += group != f.get("group_id")
            available[str(element.get("available"))] += 1
            currencies[str(f.get("currencyId"))] += 1
            used_categories[str(f.get("categoryId"))] += 1
            for k in ("price", "oldprice"):
                try:
                    n = minor(f.get(k))
                    money[f"{k}_{'missing' if n is None else 'zero' if n == 0 else 'positive'}"] += 1
                    if k == "price" and n and n > 0: positive[n] += 1
                except ValueError: money[f"{k}_invalid"] += 1
            descr = f.get("description") or ""
            count["html_description"] += bool(TAG.search(descr))
            count["description_email_like"] += bool(MAIL.search(descr))
            count["description_phone_like"] += bool(PHONE.search(descr))
            count["url_http"] += bool(re.match(r"^https?://", f.get("url") or ""))
            pp = params(element)
            count["repeated_param_names_in_offer"] += len(set(p[0] for p in pp)) < len(pp)
            for k, v in pp:
                attr_names[k] += 1
                shape = ("empty" if not v else "sentinel" if v.strip().lower() in (UNKNOWN,"не определено") else
                         "numeric" if re.fullmatch(r"\d+(?:[,.]\d+)?",v) else "text")
                attr_shapes[shape] += 1
                if k in ("Тип лицензии","Срок действия","Тип поставки"):
                    values[k][v] += 1
    digest = stream(path, visit)
    depth = Counter()
    for key in nodes:
        seen = set()
        while key and key in nodes and key not in seen:
            seen.add(key)
            key = nodes[key]
        depth["orphan" if key and key not in seen else "cycle" if key else str(len(seen))] += 1
    acc = 0
    quantiles = {}
    sum_positive = sum(positive.values())
    for amount,n in sorted(positive.items()):
        acc += n
        for q in (0.5,0.95):
            if acc >= sum_positive*q and str(q) not in quantiles: quantiles[str(q)]=amount
    return dict(bytes=path.stat().st_size,sha256=digest,meta=meta,rates=rates,count=count, distinct_ids=len(ids),
                tags=tags,present=present,nonempty=nonempty,offer_attributes=attrs,child_attributes=child_attributes,availability=available,
                currencies=currencies,money=money,unique_skus=len(skus),duplicate_sku_keys=sum(n>1 for n in skus.values()),
                duplicate_name_keys=sum(n>1 for n in names.values()),distinct_names=len(names),vendors=len(vendors),
                top_vendors=vendors.most_common(10),groups=len(groups),multi_groups=sum(n>1 for n in groups.values()),
                largest_group=max(groups.values(),default=0),categories=len(nodes),depth=depth,
                categories_used=len(used_categories),unknown_category_refs=sum(n for k,n in used_categories.items() if k not in nodes),
                params=attr_names, shapes=attr_shapes, license_examples={k:v.most_common(8) for k,v in values.items()},
                positive_minor_range=[min(positive,default=None),max(positive,default=None)],positive_quantiles=quantiles)


if __name__=="__main__":
    parser=argparse.ArgumentParser()
    parser.add_argument("--catalog",required=True,type=Path)
    parser.add_argument("--support",required=True,type=Path)
    parser.add_argument("--out",type=Path,default=ROOT/"data/processed/audit.json")
    args=parser.parse_args()
    result={"support":support(args.support,args.out.with_name("support-split.json")),"catalog":catalog(args.catalog)}
    args.out.parent.mkdir(parents=True,exist_ok=True)
    args.out.write_text(json.dumps(result,ensure_ascii=False,indent=2),encoding="utf-8")
    print("Audit complete:",result["catalog"]["count"]["offer"],"offers;",result["support"]["counts"]["rows"],"support records")
