#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Oracle runner for the vendored gtm_merge.py (PLAN §3.1 tests/oracle, M1 P-1).

Modes (synthetic inputs only; never point this at real customer files):
  --mode=meta                          Python and Unicode versions, Unicode 13 assigned ranges
  --mode=functions --cases F --out O   call PY functions on typed cases, write typed results
  --mode=workbook --file X             load a workbook with DB.__init__ and print counts
  --mode=load-state --workbook W --today D --out O
                                       typed state of DB.__init__ (engine_wrapper.dump_initial)
  --mode=state --workbook W --runs R --today D --out O
                                       P-2: per run apply_review_answers + ingest + finalize; typed state,
                                       merges, FULL similar_accounts candidate lists (D5), row refs
  --mode=changeset --in I --out O      B': PY engine on a Snapshot + rows, emits a ChangeSet with rowRefs
  --mode=schema-check --schema S --in I
                                       validate ChangeSet JSON files against changeset.schema.json

Typed encoding: {"t": "str"|"int"|"float"|"bool"|"none"|"date"|"datetime"|"time"|"timedelta"|
"list"|"tuple"|"set"|"dict"|"path"|"error", "v": ...}. Floats nan/inf are strings.
"""
import datetime as dt
import difflib
import json
import os
import re
import sys
import unicodedata
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True  # no __pycache__ next to the vendored file
sys.path.insert(0, str(HERE / 'vendor'))
import gtm_merge as gm  # noqa: E402


def enc(v):
    if v is None:
        return {'t': 'none'}
    if isinstance(v, bool):
        return {'t': 'bool', 'v': v}
    if isinstance(v, int):
        return {'t': 'int', 'v': v}
    if isinstance(v, float):
        if v != v:
            return {'t': 'float', 'v': 'nan'}
        if v in (float('inf'), float('-inf')):
            return {'t': 'float', 'v': 'inf' if v > 0 else '-inf'}
        return {'t': 'float', 'v': v}
    if isinstance(v, str):
        return {'t': 'str', 'v': v}
    if isinstance(v, dt.datetime):
        return {'t': 'datetime', 'v': v.isoformat()}
    if isinstance(v, dt.date):
        return {'t': 'date', 'v': v.isoformat()}
    if isinstance(v, dt.time):
        return {'t': 'time', 'v': v.isoformat()}
    if isinstance(v, dt.timedelta):  # [h]:mm cells; s() reads str(timedelta)
        return {'t': 'timedelta', 'v': str(v)}
    if isinstance(v, list):
        return {'t': 'list', 'v': [enc(x) for x in v]}
    if isinstance(v, tuple):
        return {'t': 'tuple', 'v': [enc(x) for x in v]}
    if isinstance(v, (set, frozenset)):
        items = [enc(x) for x in v]
        return {'t': 'set', 'v': sorted(items, key=lambda e: json.dumps(e, sort_keys=True))}
    if isinstance(v, dict):
        return {'t': 'dict', 'v': [[enc(k), enc(x)] for k, x in v.items()]}
    raise TypeError('cannot encode ' + type(v).__name__)


def dec(e):
    t, v = e['t'], e.get('v')
    if t == 'none':
        return None
    if t in ('str', 'bool', 'int'):
        return v
    if t == 'float':
        return float(v)
    if t == 'date':
        return dt.date.fromisoformat(v)
    if t == 'datetime':
        return dt.datetime.fromisoformat(v)
    if t == 'list':
        return [dec(x) for x in v]
    if t == 'tuple':
        return tuple(dec(x) for x in v)
    if t == 'dict':
        return {dec(k): dec(x) for k, x in v}
    if t == 'path':
        return Path(v)
    raise TypeError('cannot decode ' + t)


CONSTANTS = ('STATUS_RANK', 'FREE_MAIL', 'COUNTRY_MAP', 'TLD', 'AU_CITIES', 'REGION', 'IND_RULES', 'SEG_IND', 'CC2',
             'MULTI_SLD', 'LEGAL', 'ALIASES', 'ALIAS_IDX', 'LLM_HINTS', 'ACC_COLS', 'PRO_COLS', 'HIST_FIELDS_A', 'GENERIC')

FUNCTIONS = {
    's': gm.s, 'todate': gm.todate, 'num': gm.num, 'strip_accents': gm.strip_accents,
    'dom': gm.dom, 'li_key': gm.li_key, 'root_domain': gm.root_domain, 'host': gm.host,
    'name_tokens': gm.name_tokens, 'name_norm': gm.name_norm, 'person_norm': gm.person_norm,
    'account_key': gm.account_key, 'prospect_key': gm.prospect_key,
    'country_norm': gm.country_norm, 'country_from_domain': gm.country_from_domain, 'country_code': gm.country_code,
    'region': gm.region, 'industry_norm': gm.industry_norm, 'size_band': gm.size_band, 'seniority': gm.seniority,
    'segment': gm.segment, 'norm_header': gm.norm_header, 'map_headers': gm.map_headers, 'guess_llm': gm.guess_llm,
    'map_status': gm.map_status, 'read_table_rows': gm.read_table_rows,
    'sequence_ratio': lambda a, b: difflib.SequenceMatcher(None, a, b).ratio(),
    'const': lambda name: (gm.DB.GENERIC if name == 'GENERIC' else getattr(gm, name)) if name in CONSTANTS else None,
    # Probes of the Python builtins the port re-implements (str.title, str.lower, \W, \d + int, splitlines).
    'py_title': lambda t: t.title(),
    'py_lower': lambda t: t.lower(),
    'py_sub_nonword': lambda t: re.sub(r'\W', '', t),
    'py_int_digits': lambda t: [int(x) for x in re.findall(r'\d+', t)],
    'py_splitlines': lambda t: t.splitlines(),
}


def run_functions(cases_path, out_path):
    cases = json.loads(Path(cases_path).read_text(encoding='utf-8'))
    results = []
    for case in cases:
        try:
            results.append(enc(FUNCTIONS[case['fn']](*[dec(a) for a in case['args']])))
        except Exception as e:  # the TS port must fail on the same inputs
            results.append({'t': 'error', 'v': type(e).__name__})
    Path(out_path).write_text(json.dumps({'meta': meta(False), 'results': results}, ensure_ascii=True), encoding='utf-8')


def meta(with_ranges=True):
    m = {'python': '%d.%d.%d' % sys.version_info[:3], 'unidata': unicodedata.unidata_version}
    if with_ranges:
        ranges, start = [], None
        for cp in range(0x110000):
            ok = unicodedata.category(chr(cp)) not in ('Cn', 'Cs', 'Co')
            if ok and start is None:
                start = cp
            if not ok and start is not None:
                ranges.append([start, cp - 1])
                start = None
        if start is not None:
            ranges.append([start, 0x10FFFF])
        m['assigned'] = ranges
    return m


def run_workbook(path):
    db = gm.DB(Path(path))
    orphan_deals = sum(1 for d in db.deals if d['_acc'] is None)
    print(json.dumps({'accounts': len(db.accounts), 'prospects': len(db.prospects), 'deals': len(db.deals),
                      'reviews': len(db.review), 'log': len(db.log), 'sources': len(db.sources),
                      'excluded': len(db.excluded), 'orphanDeals': orphan_deals}))


def write_json(path, obj):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w', encoding='utf-8') as f:
        json.dump(obj, f, ensure_ascii=True)


def main():
    args = dict(a.split('=', 1) if '=' in a else (a, '') for a in sys.argv[1:])
    mode = args.get('--mode')
    if mode == 'meta':
        print(json.dumps(meta()))
    elif mode == 'functions':
        run_functions(args['--cases'], args['--out'])
    elif mode == 'workbook':
        run_workbook(args['--file'])
    elif mode in ('load-state', 'state'):
        import engine_wrapper as ew
        runs = json.loads(Path(args['--runs']).read_text(encoding='utf-8')) if mode == 'state' else []
        out = ew.run_state(Path(args['--workbook']), runs, args['--today'], load_only=mode == 'load-state')
        write_json(args['--out'], out)
    elif mode == 'changeset':
        import engine_wrapper as ew
        write_json(args['--out'], ew.run_changeset(json.loads(Path(args['--in']).read_text(encoding='utf-8'))))
    elif mode == 'schema-check':
        import schema_check
        schema = json.loads(Path(args['--schema']).read_text(encoding='utf-8'))
        bad = 0
        for f in args['--in'].split(','):
            errs = schema_check.validate(schema, json.loads(Path(f).read_text(encoding='utf-8')))
            bad += 1 if errs else 0
            # paths and rule names only, never values
            print(json.dumps({'file': Path(f).name, 'errors': errs[:20]}))
        return 1 if bad else 0
    else:
        print(__doc__, file=sys.stderr)
        return 2
    return 0


if __name__ == '__main__':
    os.environ.setdefault('PYTHONIOENCODING', 'utf-8')
    sys.exit(main())
