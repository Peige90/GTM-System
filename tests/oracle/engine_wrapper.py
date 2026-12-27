# -*- coding: utf-8 -*-
"""Engine side of the oracle (PLAN M3a, P-2, B2'): runs the vendored gtm_merge.py engine
(DB 472-856, ingest_file 877-954) without editing it.

* State mode (P-2): load a workbook with DB.__init__, then for each run apply_review_answers,
  ingest one inbox file (or none) and finalize; dump typed state. Instrumentation wraps DB
  methods on the instance: merges are logged, similar_accounts keeps the FULL candidate list
  (D5: no [:3] cut), every row's account (upsert_account's return) and prospect (the record
  upsert_prospect passes to _index_pro, PY 665; PY returns nothing) are recorded.
* ChangeSet mode (B'): build a DB from a Snapshot (src/domain/snapshot.ts) instead of a
  workbook, run the rows, and emit a ChangeSet (src/domain/changeset.ts) with rowRefs.

TODAY (PY 394) and the inbox file's mtime (PY 883) are frozen by the caller. read_table_rows is
replaced by the tables given (the TS reader's output), so both engines see the same rows.
"""
import copy
import datetime as dt
import time
from collections import Counter

import gtm_merge as gm

YES = ('yes', 'y', 'co', 'có', 'ok', 'x')
NO = ('no', 'n', 'khong', 'không', 'ko')


# ---------------------------------------------------------------------------------------------- typed values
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
    if isinstance(v, (dt.time, dt.timedelta)):
        return {'t': 'str', 'v': str(v)}
    return {'t': 'str', 'v': str(v)}


def dec_cell(e):
    t, v = e['t'], e.get('v')
    if t == 'none':
        return None
    if t == 'float':
        return float(v)
    if t == 'date':
        return dt.date.fromisoformat(v)
    if t == 'datetime':
        return dt.datetime.fromisoformat(v)
    return v


def rec_cols(r):
    return {k: enc(v) for k, v in r.items() if not k.startswith('_')}


def same(a, b):
    return type(a) is type(b) and a == b


# ---------------------------------------------------------------------------------------------- instrumentation
class Capture:
    """Wraps DB methods on one instance (the vendored file is not touched)."""

    def __init__(self, db, first_new_pidx, own=None):
        self.db = db
        # App own status per account (D4: raised by row statuses and merges, not by the prospects' rollup).
        self.own = own
        self.merges, self.cands, self.row_acc, self.row_pro = [], [], {}, {}
        self.review_refs = {}
        self.cur_row, self.capturing, self.last_p = None, False, None
        self.next_pidx = first_new_pidx
        o_ma, o_mp, o_sim = db.merge_accounts, db.merge_prospects, db.similar_accounts
        o_ua, o_up, o_ip, o_cp, o_fin = db.upsert_account, db.upsert_prospect, db._index_pro, db._create_prospect, db.finalize

        def merge_accounts(ia, ib, why):
            B = db.accounts[ib]
            self.merges.append({'entity': 'account', 'keep': ia, 'drop': ib, 'why': why, 'dropKeyAtMerge': gm.account_key(B),
                                'dropOldKey': B.get('_oldkey') or '', 'dropLabel': str(B.get('Company'))})
            if self.own is not None:
                self.own[ia] = max_status(self.own.get(ia, 'Target'), self.own.get(ib, 'Target'))
            return o_ma(ia, ib, why)

        def merge_prospects(pa, pb, why):
            akey = db.accounts[pb['_acc']].get('Account key') or '' if pb['_acc'] in db.accounts else ''
            self.merges.append({'entity': 'prospect', 'keep': pa['_pidx'], 'drop': pb['_pidx'], 'why': why,
                                'dropKeyAtMerge': gm.prospect_key(pb, akey), 'dropOldKey': pb.get('_oldkey') or '',
                                'dropLabel': str(pb.get('Full name'))})
            return o_mp(pa, pb, why)

        def similar_accounts(iid, limit=3):
            full = o_sim(iid, limit=10 ** 9)
            self.cands.append({'acc': iid, 'list': [[j, why] for j, why in full]})
            return full[:limit]

        def upsert_account(rec, src, report):
            iid = o_ua(rec, src, report)
            if self.own is not None:
                self.own[iid] = max_status(self.own.get(iid, 'Target'), rec.get('Status') or 'Target')
            self.cur_row = report['rows'] - 1
            self.row_acc[self.cur_row] = iid
            return iid

        def upsert_prospect(iid, rec, src, report):
            self.capturing, self.last_p = True, None
            try:
                o_up(iid, rec, src, report)
            finally:
                self.capturing = False
            self.row_pro[self.cur_row] = self.last_p

        def _index_pro(p):
            if self.capturing:
                self.last_p = p  # PY 665: the record upsert_prospect worked on
            return o_ip(p)

        def _create_prospect(iid, rec, report):
            p = o_cp(iid, rec, report)
            p['_pidx'] = self.next_pidx
            self.next_pidx += 1
            return p

        def finalize():
            for r in db.review:
                if isinstance(r.get('Key A'), tuple):
                    kind, x = r['Key A']
                    _, y = r['Key B']
                    self.review_refs[id(r)] = ('account', x, y) if kind == '@acc' else ('prospect', x['_pidx'], y['_pidx'])
            return o_fin()

        db.merge_accounts, db.merge_prospects, db.similar_accounts = merge_accounts, merge_prospects, similar_accounts
        db.upsert_account, db.upsert_prospect, db._index_pro = upsert_account, upsert_prospect, _index_pro
        db._create_prospect, db.finalize = _create_prospect, finalize


def max_status(a, b):
    return b if gm.STATUS_RANK.get(b, 0) > gm.STATUS_RANK.get(a, 0) else a


class FakePath:
    """What ingest_file reads from its path argument: name, suffix and mtime (PY 882-883, 952)."""

    def __init__(self, name, mdate):
        self.name = name
        self.suffix = ('.' + name.rsplit('.', 1)[1]) if '.' in name else ''
        y, m, d = (int(x) for x in mdate.split('-'))
        self._mtime = time.mktime((y, m, d, 12, 0, 0, 0, 0, -1))  # local noon: fromtimestamp() gives that date

    def stat(self):
        class St:
            pass
        st = St()
        st.st_mtime = self._mtime
        return st


def run_rows(db, cap, name, mdate, tables):
    """ingest_file on the given tables (read_table_rows replaced); returns the report Counter."""
    rep = Counter()
    rep['note'] = ''
    rep['llm'] = ''
    saved = gm.read_table_rows
    gm.read_table_rows = lambda _path: tables
    try:
        gm.ingest_file(db, FakePath(name, mdate), rep)
    finally:
        gm.read_table_rows = saved
    return rep


def tag_prospects(db):
    for i, p in enumerate(db.prospects):
        p['_pidx'] = i
    return len(db.prospects)


def resolve_chains(cap):
    acc, pro = {}, {}
    for m in cap.merges:
        (acc if m['entity'] == 'account' else pro)[m['drop']] = m['keep']

    def fa(x):
        while x in acc:
            x = acc[x]
        return x

    def fp(x):
        while x is not None and x in pro:
            x = pro[x]
        return x
    return fa, fp


# ---------------------------------------------------------------------------------------------- state mode (P-2)
def dump_initial(db):
    tag_prospects(db)
    return {
        'accounts': [{'id': iid, 'oldKey': a.get('_oldkey') or '', 'cols': rec_cols(a)} for iid, a in db.accounts.items()],
        'prospects': [{'pidx': p['_pidx'], 'acc': p['_acc'], 'oldKey': p.get('_oldkey') or '', 'cols': rec_cols(p)} for p in db.prospects],
        'reviews': [{c: enc(r.get(c)) for c in gm.REVIEW_COLS} for r in db.review],
        'extraAccountCols': db.extra_acols, 'extraProspectCols': db.extra_pcols,
        # Deals as DB.__init__ read them, in sheet order (P-9 compares every DEAL_COLS cell, G5 C1).
        'deals': [{'acc': d['_acc'], 'cols': rec_cols(d)} for d in db.deals],
    }


def dump_final(db0, db, cap, rep, ans):
    fa, fp = resolve_chains(cap)
    before_a = {iid: a for iid, a in db0.accounts.items()}
    before_p = {p['_pidx']: p for p in db0.prospects}
    acc_out = []
    for iid, a in db.accounts.items():
        b = before_a.get(iid)
        cols = rec_cols(a)
        if b is not None and all(same(a.get(k), b.get(k)) for k in set(a) | set(b) if not k.startswith('_')):
            acc_out.append({'id': iid, 'same': True})
        else:
            acc_out.append({'id': iid, 'cols': cols})
    pro_out = []
    for p in db.prospects:
        b = before_p.get(p['_pidx'])
        if b is not None and b['_acc'] == p['_acc'] and all(same(p.get(k), b.get(k)) for k in set(p) | set(b) if not k.startswith('_')):
            pro_out.append({'pidx': p['_pidx'], 'acc': p['_acc'], 'same': True})
        else:
            pro_out.append({'pidx': p['_pidx'], 'acc': p['_acc'], 'cols': rec_cols(p)})
    reviews = []
    for r in db.review:
        refs = cap.review_refs.get(id(r))
        if refs is None:
            continue
        reviews.append({'entity': refs[0], 'a': refs[1], 'b': refs[2], 'why': r['Lý do gợi ý'], 'keyA': r['Key A'], 'keyB': r['Key B'],
                        'descA': r['Bản ghi A (giữ lại)'], 'descB': r['Bản ghi B (gộp vào A)']})
    rows = sorted(set(cap.row_acc) | set(range(rep['rows'])))
    row_refs = []
    for n in rows:
        if n in cap.row_acc:
            p = cap.row_pro.get(n)
            row_refs.append({'row': n, 'acc': fa(cap.row_acc[n]), 'pro': fp(p['_pidx']) if p is not None else None})
        else:
            row_refs.append({'row': n, 'skipped': True})
    return {
        'accounts': acc_out, 'prospects': pro_out, 'reviews': reviews, 'merges': cap.merges, 'candidates': cap.cands,
        'rowRefs': row_refs,
        'report': {k: rep[k] for k in ('rows', 'acc_new', 'acc_match', 'pro_new', 'pro_match', 'review', 'skipped')},
        'reviewAnswers': {'yes': ans['yes'], 'no': ans['no']},
    }


def tables_from_json(tables):
    return [(t['sheet'], t['headers'], {int(i): k for i, k in t['mapping']}, [[dec_cell(c) for c in row] for row in t['body']]) for t in tables]


def run_state(workbook, runs, today, load_only=False):
    gm.TODAY = dt.date.fromisoformat(today)
    db0 = gm.DB(workbook)
    initial = dump_initial(db0)
    if load_only:
        return {'initial': initial}
    out = []
    for run in runs:
        db = copy.deepcopy(db0)
        cap = Capture(db, len(db.prospects))
        ans = db.apply_review_answers()
        if run.get('similarAll'):
            # like --scan-existing (858) but every account and no cap: the full candidate lists are kept (D5)
            for iid in sorted(db.accounts):
                db.similar_accounts(iid)
        if run.get('tables') is not None:
            rep = run_rows(db, cap, run['fileName'], run['mdate'], tables_from_json(run['tables']))
        elif run.get('file'):
            from pathlib import Path
            rep = Counter()
            rep['note'] = ''
            rep['llm'] = ''
            gm.ingest_file(db, Path(run['file']), rep)
        else:
            rep = Counter()
        merged, pmerged = db.finalize()
        final = dump_final(db0, db, cap, rep, ans)
        final['name'] = run['name']
        final['merged'], final['pmerged'] = merged, pmerged
        out.append(final)
    return {'runs': out}


# ---------------------------------------------------------------------------------------------- ChangeSet mode (B')
S_NORMALISED_A = ('Notes', 'History (dữ liệu khác nhau)', 'Sources', 'Campaign / List', 'Owner / PIC', 'Channel / Lead source', 'Data flag')
S_NORMALISED_P = ('Notes', 'History (dữ liệu khác nhau)', 'Sources', 'Owner / PIC', 'Channel', 'Data flag')
RANK = gm.STATUS_RANK


def db_from_snapshot(snap, fmap):
    """A DB whose state is the Snapshot, as DB.__init__ would hold it (PY 409-469)."""
    db = gm.DB.__new__(gm.DB)
    db.path, db.extra_acols, db.extra_pcols = None, [], []
    db.accounts, db.n, db.prospects, db.deals = {}, 0, [], []
    db.sources, db.excluded, db.review, db.log, db.readme_extra, db.touched = [], [], [], [], [], set()
    acc_cols = {excel: fid for excel, fid in fmap['account']}
    pro_cols = {excel: fid for excel, fid in fmap['prospect']}
    aliases, conflicts = {}, {}
    for al in snap['accountAliases']:
        aliases.setdefault(al['accountId'], []).append(al['aliasKey'])
    for c in snap['conflicts']:
        conflicts.setdefault((c['accountId'], c['prospectId']), []).append(f'{c["field"]}: "{c["incoming"]}" ({c["source"]}) khác với ""')
    ids, refs = {}, {}
    for a in snap['accounts']:
        iid = db._new_id()
        ids[a['id']], refs[iid] = iid, a['id']
        r = {c: None for c in gm.ACC_COLS}
        for excel, fid in acc_cols.items():
            if fid not in ('sources', 'data_flags', 'own_status'):
                r[excel] = a['fields'].get(fid)
        r['Status'] = a['status']  # PY's Status as loaded = the stored rollup; finalize raises it again (812)
        r['Account key'] = a['key']
        r['Key phụ (đã gộp)'] = '; '.join(aliases.get(a['id'], [])) or None
        r['Campaign / List'] = '; '.join(a['tags'])
        r['Sources'] = '; '.join(a['sources'])
        r['Data flag'] = '; '.join(a['dataFlags'])
        r['History (dữ liệu khác nhau)'] = '\n'.join(conflicts.get((a['id'], None), []))
        for k in S_NORMALISED_A:
            r[k] = gm.s(r.get(k))
        r['_id'], r['_oldkey'] = iid, a['key']
        db.accounts[iid] = r
    pro_by_ref = {}
    for i, p in enumerate(snap['prospects']):
        r = {c: None for c in gm.PRO_COLS}
        for excel, fid in pro_cols.items():
            if fid not in ('sources', 'data_flags'):
                r[excel] = p['fields'].get(fid)
        r['Status'] = p['status']
        r['Prospect key'] = p['key']
        r['Sources'] = '; '.join(p['sources'])
        r['Data flag'] = '; '.join(p['dataFlags'])
        r['History (dữ liệu khác nhau)'] = '\n'.join(conflicts.get((p['accountId'], p['id']), []))
        for k in S_NORMALISED_P:
            r[k] = gm.s(r.get(k))
        r['_acc'], r['_oldkey'], r['_pidx'] = ids[p['accountId']], p['key'], i
        db.prospects.append(r)
        pro_by_ref[p['id']] = r
    # Existing reviews keep their stored keys (PY dedups review rows by key text, 852).
    for rv in snap['reviews']:
        if rv['decision'] not in ('pending', 'no'):
            continue
        db.review.append({'Loại': 'Account' if rv['entity'] == 'account' else 'Prospect', 'Bản ghi A (giữ lại)': '', 'Key A': rv['aKey'],
                          'Bản ghi B (gộp vào A)': '', 'Key B': rv['bKey'], 'Lý do gợi ý': '', 'Gộp? (Yes/No)': 'No' if rv['decision'] == 'no' else '',
                          'Ngày phát hiện': gm.TODAY, 'Trạng thái': 'Giữ riêng' if rv['decision'] == 'no' else 'Chờ bạn chọn'})
    db.reindex()
    return db, ids, refs, pro_by_ref


def nv(v):
    """Field value as the ChangeSet carries it: None for empty, dates as YYYY-MM-DD."""
    if v is None or v == '':
        return None
    if isinstance(v, (dt.date, dt.datetime)):
        return v.isoformat()[:10]
    return v if isinstance(v, str) else str(v)


def split_list(v):
    return [x.strip() for x in gm.s(v).split(';') if x.strip()]


def values(r, cols, own=None):
    out = {}
    for excel, fid in cols:
        if fid == 'own_status':
            out[fid] = own
        elif fid in ('sources', 'data_flags'):
            out[fid] = split_list(r.get(excel))
        else:
            out[fid] = nv(r.get(excel))
    out['next_action_due'] = None
    return out


def run_changeset(inp):
    """B': PY engine on a Snapshot + tables -> ChangeSet (engine "py")."""
    gm.TODAY = dt.date.fromisoformat(inp['today'])
    snap, fmap = inp['snapshot'], inp['fieldMap']
    db, ids, refs, pro_by_ref = db_from_snapshot(snap, fmap)
    snap_acc = {a['id']: a for a in snap['accounts']}
    snap_pro = {p['id']: p for p in snap['prospects']}
    start = {iid: copy.copy(r) for iid, r in db.accounts.items()}
    pstart = {p['_pidx']: copy.copy(p) for p in db.prospects}
    cap = Capture(db, len(db.prospects), own={iid: snap_acc[ref]['ownStatus'] for iid, ref in refs.items()})
    for m in inp.get('merges', []):
        if m['entity'] == 'account':
            db.merge_accounts(ids[m['keepId']], ids[m['dropId']], 'Bạn chọn gộp ở sheet Cần kiểm tra')
        else:
            db.merge_prospects(pro_by_ref[m['keepId']], pro_by_ref[m['dropId']], 'Bạn chọn gộp ở sheet Cần kiểm tra')
    rep = Counter()
    if inp.get('tables') is not None:
        rep = run_rows(db, cap, inp['fileName'], inp['mdate'], tables_from_json(inp['tables']))
    pre_a = {iid: dict(r) for iid, r in db.accounts.items()}
    pre_p = {p['_pidx']: dict(p) for p in db.prospects}
    merged, pmerged = db.finalize()
    fa, fp = resolve_chains(cap)
    acols, pcols = fmap['account'], fmap['prospect']

    n0 = len(snap['prospects'])
    created_a = [i for i in range(1, db.n + 1) if i not in refs]
    tmp_a = {iid: f'tmp:acc:{k + 1}' for k, iid in enumerate(created_a)}
    tmp_p = {x: f'tmp:pro:{x - n0 + 1}' for x in range(n0, cap.next_pidx)}
    aref = lambda iid: refs.get(iid) or tmp_a[iid]  # noqa: E731
    prf = lambda x: snap['prospects'][x]['id'] if x < n0 else tmp_p[x]  # noqa: E731
    max_seq = max([a['seq'] for a in snap['accounts']] or [0])
    max_pseq = max([p['seq'] for p in snap['prospects']] or [0])
    kept = set()
    for m in cap.merges:
        kept.add(('a', fa(m['keep'])) if m['entity'] == 'account' else ('p', fp(m['keep'])))

    cs = {'version': 1, 'engine': 'py', 'accounts': {'create': [], 'update': []}, 'prospects': {'create': [], 'update': []},
          'merges': [], 'aliases': {'account': [], 'prospect': []}, 'reviews': {'create': []}, 'tags': {'ensure': [], 'add': [], 'remove': []},
          'events': [], 'rowRefs': [], 'skippedRows': [],
          'summary': {'rows': rep['rows'], 'accountsNew': rep['acc_new'], 'accountsMatched': rep['acc_match'], 'prospectsNew': rep['pro_new'],
                      'prospectsMatched': rep['pro_match'], 'reviews': rep['review'], 'skipped': rep['skipped'],
                      'mergedAccounts': merged, 'mergedProspects': pmerged}}
    ev = cs['events']

    def changes(entity, aref_, pref_, before, after, pre, is_kept):
        st = {}
        for fid, v in after.items():
            if before.get(fid) == v:
                continue
            st[fid] = v
            if fid in ('own_status', 'status'):
                ev.append({'type': 'status_changed', 'accountRef': aref_, 'prospectRef': pref_,
                           'payload': {'entity': entity, 'from': before.get(fid), 'to': v, 'locked': False}})
            elif fid == 'outcome' and before.get(fid) in OUTCOMES + (None,) and v in OUTCOMES + (None,):
                ev.append({'type': 'outcome_changed', 'accountRef': aref_, 'prospectRef': pref_,
                           'payload': {'entity': entity, 'from': before.get(fid), 'to': v, 'locked': False}})
            else:
                reason = 'import' if pre.get(fid) != before.get(fid) else ('merge' if is_kept else 'derived')
                ev.append({'type': 'field_changed', 'accountRef': aref_, 'prospectRef': pref_,
                           'payload': {'entity': entity, 'field': fid, 'from': before.get(fid), 'to': v, 'locked': False, 'reason': reason}})
        return st

    def snap_values(s0, cols, own=None, status=None):
        out = {}
        for excel, fid in cols:
            if fid == 'own_status':
                out[fid] = own
            elif fid == 'status':
                out[fid] = status
            elif fid == 'sources':
                out[fid] = list(s0['sources'])
            elif fid == 'data_flags':
                out[fid] = list(s0['dataFlags'])
            else:
                out[fid] = nv(s0['fields'].get(fid))
        out['next_action_due'] = nv(s0['fields'].get('next_action_due'))
        return out

    for iid, a in db.accounts.items():
        if iid in refs:
            s0 = snap_acc[refs[iid]]
            own = cap.own.get(iid, s0['ownStatus'])
            vals = values(a, acols, own)
            vals['next_action_due'] = nv(s0['fields'].get('next_action_due'))
            before = snap_values(s0, acols, own=s0['ownStatus'])
            pre = values(pre_a.get(iid, a), acols, own)
            pre['next_action_due'] = before['next_action_due']
            st = changes('account', refs[iid], None, before, vals, pre, ('a', iid) in kept)
            if st or a['Account key'] != s0['key']:
                u = {'id': refs[iid], 'set': st}
                if a['Account key'] != s0['key']:
                    u['key'] = a['Account key']
                cs['accounts']['update'].append(u)
        else:
            own = cap.own.get(iid, 'Target')
            vals = values(a, acols, own)
            fields = {k: v for k, v in vals.items() if v is not None and v != []}
            cs['accounts']['create'].append({'ref': aref(iid), 'key': a['Account key'], 'seq': max_seq + created_a.index(iid) + 1, 'fields': fields, 'lockedFields': []})
            ev.append({'type': 'created', 'accountRef': aref(iid), 'prospectRef': None, 'payload': {'entity': 'account', 'status': own}})
    for p in db.prospects:
        x = p['_pidx']
        acc_ref = aref(p['_acc'])
        st_ = gm.s(p.get('Status'))
        status = st_ if st_ in RANK else 'Target'
        vals = values(p, pcols)
        vals['status'] = status
        if x < len(snap['prospects']):
            s0 = snap['prospects'][x]
            vals['next_action_due'] = nv(s0['fields'].get('next_action_due'))
            before = snap_values(s0, pcols, status=s0['status'])
            pre = values(pre_p.get(x, p), pcols)
            ps = gm.s(pre_p.get(x, p).get('Status'))
            pre['status'] = ps if ps in RANK else 'Target'
            pre['next_action_due'] = before['next_action_due']
            stt = changes('prospect', acc_ref, s0['id'], before, vals, pre, ('p', x) in kept)
            moved = acc_ref != s0['accountId']
            if stt or p['Prospect key'] != s0['key'] or moved:
                u = {'id': s0['id'], 'set': stt}
                if p['Prospect key'] != s0['key']:
                    u['key'] = p['Prospect key']
                if moved:
                    u['accountRef'] = acc_ref
                cs['prospects']['update'].append(u)
        else:
            fields = {k: v for k, v in vals.items() if v is not None and v != []}
            cs['prospects']['create'].append({'ref': prf(x), 'accountRef': acc_ref, 'key': p['Prospect key'], 'seq': max_pseq + (x - n0) + 1,
                                              'fields': fields, 'lockedFields': []})
            ev.append({'type': 'created', 'accountRef': acc_ref, 'prospectRef': prf(x), 'payload': {'entity': 'prospect', 'status': status}})

    # merges of existing records, merged events, every new alias PY adds (743-745)
    derived = {}
    init_alias = {}
    for al in snap['accountAliases']:
        init_alias.setdefault(al['accountId'], set()).add(al['aliasKey'])
    for m in cap.merges:
        if m['entity'] == 'account':
            if m['drop'] not in refs:
                continue
            keep_ref = aref(m['keep'])
            drop_ref = refs[m['drop']]
            cs['merges'].append({'entity': 'account', 'keep': keep_ref, 'drop': drop_ref, 'reason': reason_of(m['why']), 'reviewId': None})
            # applyChangeSet only re-points B's existing alias rows; every new alias is listed (changeset.ts header)
            derived[keep_ref] = derived.get(keep_ref, set()) | init_alias.get(drop_ref, set()) | derived.get(drop_ref, set())
            ev.append({'type': 'merged', 'accountRef': aref(fa(m['keep'])), 'prospectRef': None,
                       'payload': {'entity': 'account', 'droppedId': drop_ref, 'droppedKey': m['dropOldKey'] or m['dropKeyAtMerge'],
                                   'droppedLabel': m['dropLabel'][:1000], 'reason': reason_of(m['why']), 'reviewId': None}})
        else:
            if m['drop'] >= len(snap['prospects']):
                continue
            kp = fp(m['keep'])
            kacc = next(p['_acc'] for p in db.prospects if p['_pidx'] == kp)
            cs['merges'].append({'entity': 'prospect', 'keep': prf(m['keep']), 'drop': snap['prospects'][m['drop']]['id'], 'reason': reason_of(m['why']), 'reviewId': None})
            ev.append({'type': 'merged', 'accountRef': aref(fa(kacc)), 'prospectRef': prf(kp),
                       'payload': {'entity': 'prospect', 'droppedId': snap['prospects'][m['drop']]['id'], 'droppedKey': m['dropOldKey'] or m['dropKeyAtMerge'],
                                   'droppedLabel': m['dropLabel'][:1000], 'reason': reason_of(m['why']), 'reviewId': None}})
    for iid, a in db.accounts.items():
        ref = aref(iid)
        skip = init_alias.get(ref, set()) | derived.get(ref, set())
        for al in split_list(a.get('Key phụ (đã gộp)')):
            if al not in skip:
                cs['aliases']['account'].append({'aliasKey': al, 'accountRef': ref, 'reason': 'merge'})

    # field_conflict events: History lines that are new on the record kept
    old_lines = {}
    for iid, r in start.items():
        old_lines[('a', iid)] = set(gm.s(r.get('History (dữ liệu khác nhau)')).split('\n')) - {''}
    for x, r in pstart.items():
        old_lines[('p', x)] = set(gm.s(r.get('History (dữ liệu khác nhau)')).split('\n')) - {''}
    for m in cap.merges:
        k_keep = ('a', fa(m['keep'])) if m['entity'] == 'account' else ('p', fp(m['keep']))
        k_drop = ('a', m['drop']) if m['entity'] == 'account' else ('p', m['drop'])
        old_lines[k_keep] = old_lines.get(k_keep, set()) | old_lines.get(k_drop, set())
    for iid, a in db.accounts.items():
        for line in gm.s(a.get('History (dữ liệu khác nhau)')).split('\n'):
            if line and line not in old_lines.get(('a', iid), set()):
                ev.append({'type': 'field_conflict', 'accountRef': aref(iid), 'prospectRef': None, 'payload': hist_payload('account', line)})
    for p in db.prospects:
        for line in gm.s(p.get('History (dữ liệu khác nhau)')).split('\n'):
            if line and line not in old_lines.get(('p', p['_pidx']), set()):
                ev.append({'type': 'field_conflict', 'accountRef': aref(p['_acc']), 'prospectRef': prf(p['_pidx']), 'payload': hist_payload('prospect', line)})

    for r in db.review:
        refs_ = cap.review_refs.get(id(r))
        if refs_ is None:
            continue
        ent, x, y = refs_
        cs['reviews']['create'].append({'entity': ent, 'a': aref(x) if ent == 'account' else prf(x), 'b': aref(y) if ent == 'account' else prf(y),
                                        'reason': r['Lý do gợi ý'], 'aKey': r['Key A'], 'bKey': r['Key B'],
                                        'aLabel': r['Bản ghi A (giữ lại)'][:1000], 'bLabel': r['Bản ghi B (gộp vào A)'][:1000]})
    for n in range(rep['rows']):
        if n in cap.row_acc:
            p = cap.row_pro.get(n)
            cs['rowRefs'].append({'row': n, 'accountRef': aref(fa(cap.row_acc[n])), 'prospectRef': prf(fp(p['_pidx'])) if p is not None else None})
        else:
            cs['skippedRows'].append({'row': n, 'reason': 'missing_company'})
    return cs


OUTCOMES = ('Not started', 'Open', 'On hold', 'Lost', 'Won', 'Disqualified')


def reason_of(why):
    return 'auto_key' if why == 'Tự gộp vì trùng key' else 'review'


def hist_payload(entity, line):
    import re
    m = re.match(r'^(.+?): "([\s\S]*)" \(([^()]*(?:\([^()]*\)[^()]*)*)\) khác với "([\s\S]*)"$', line)
    if not m:
        return {'entity': entity, 'raw': line}
    return {'entity': entity, 'field': m.group(1), 'incoming': m.group(2), 'source': m.group(3), 'current': m.group(4)}
