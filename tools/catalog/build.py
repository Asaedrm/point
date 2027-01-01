"""Run locally against the Mexican Open Facts extract. No model or remote lookups."""
import hashlib
import json
import re
import sys
import unicodedata
from collections import Counter
from pathlib import Path

import duckdb

ROOT = Path(__file__).resolve().parents[2]
SOURCE = 'https://github.com/Minepacman/codigos-barras-mx'
DEPARTMENTS = {
    'Mascotas': r'croquetas|alimento para (?:perros|gatos)',
    'Bebés': r'pañales|papilla para beb[eé]',
    'Limpieza': r'detergente|desengrasante|lavatrastes',
    'Higiene personal': r'shampoo|champú|pasta dental|desodorante',
    'Lácteos': r'yogur[t]?|queso|leche entera',
    'Bebidas': r'refresco|agua mineral|jugo de',
    'Botanas': r'papas fritas|chicharrones',
    'Papelería': r'cuaderno|bolígrafo',
    'Ferretería': r'desarmador|tornillos',
    'Farmacia': r'gasas|vendas elásticas',
}


def valid(code):
    if not re.fullmatch(r'[0-9]{8}|[0-9]{12,14}', code) or len(set(code)) == 1:
        return False
    return sum(int(n) * (3 if i % 2 else 1) for i, n in enumerate(code[::-1])) % 10 == 0


def clean(value):
    return ' '.join(unicodedata.normalize('NFC', value or '').split())


def normalize(row):
    code, name, brand, quantity, unit, pack, category, source = map(clean, row)
    if not valid(code):
        return 'gtin'
    if source not in {'off', 'obf', 'opf', 'opff', 'manual'}:
        return 'source'
    if len(name) < 3 or not any(ch.isalpha() for ch in name) or name.casefold() in {'desconocido', 'sin nombre', 'unknown'}:
        return 'name'
    unit = unit.lower()
    if quantity and unit and re.fullmatch(r'\d+([.,]\d+)?', quantity) and not re.search(r'[x×*]', pack, re.I):
        pack = quantity.replace(',', '.') + ' ' + unit
    if not category or category == 'Otros':
        category = next((k for k, rule in DEPARTMENTS.items() if re.search(r'\b(?:' + rule + r')\b', name, re.I)), 'Otros')
    if max(map(len, (name, category, pack, brand))) > 150:
        return 'length'
    quality = 40 + 20 * bool(brand) + 20 * bool(pack) + 20 * (category != 'Otros')
    return dict(code=code, name=name, brand=brand, pack=pack, category=category, source=source, quality=quality)


def build(csv, output):
    # The source is already filtered for Mexico. 750 alone never includes or excludes an item.
    db = duckdb.connect()
    db.execute("""CREATE TABLE incoming AS
        SELECT codigo,nombre,marca,cantidad,unidad,contenido,categoria,fuente
        FROM read_csv(?, header=true, all_varchar=true, delim=',') ORDER BY codigo, fuente, nombre""", [str(csv)])
    rows = {}
    conflicts = set()
    rejected = []
    counts = Counter()
    for raw in db.execute("SELECT * FROM incoming").fetchall():
        counts['input'] += 1
        item = normalize(raw)
        if isinstance(item, str):
            rejected.append((item, raw))
            counts[item] += 1
            continue
        key = item['code'].zfill(14)
        prior = rows.get(key)
        if key in conflicts or (prior and any(prior[k] and item[k] and prior[k].casefold() != item[k].casefold() for k in ('name','brand','pack'))):
            conflicts.add(key)
            if prior:
                rejected.append(('conflict', rows.pop(key)))
                counts['conflict'] += 1
            rejected.append(('conflict', item))
            counts['conflict'] += 1
            continue
        if prior:
            counts['duplicates'] += 1
            if prior['quality'] >= item['quality']:
                continue
        rows[key] = item
    if not rows:
        raise ValueError('No hay productos válidos')
    review = csv.with_suffix('.review.jsonl')
    review.write_text(''.join(json.dumps(r, ensure_ascii=False)+'\n' for r in rejected), encoding='utf8')
    payload = dict(source=SOURCE, sha256=hashlib.sha256(csv.read_bytes()).hexdigest(),
        notice='Contiene información de Open Food Facts, disponible bajo la Open Database License (ODbL).',
        license='https://opendatacommons.org/licenses/odbl/1-0/',
        contents='https://opendatacommons.org/licenses/dbcl/1-0/',
        products=list(rows.values()))
    data = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode()
    if not output.exists() or output.read_bytes() != data:
        temp = output.with_suffix('.tmp')
        temp.write_bytes(data)
        temp.replace(output)
    counts['published'] = len(rows)
    print(dict(counts), dict(Counter(r['source'] for r in rows.values())))


if __name__ == '__main__':
    build(Path(sys.argv[1]), ROOT / 'mobile/assets/catalogo-mx.txt')
