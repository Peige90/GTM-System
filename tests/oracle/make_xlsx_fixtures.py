#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Writes the hand-made workbooks of tests/oracle/synthetic/xlsx/ (all data invented).

exceljs and openpyxl always write a correct <dimension> tag and never write "250.0", so these
files are plain XML in an uncompressed zip with a fixed timestamp: the output is the same on
every run. Usage: python3 tests/oracle/make_xlsx_fixtures.py
"""
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

OUT = Path(__file__).resolve().parent / 'synthetic' / 'xlsx'
NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
# cellXfs index -> number format
FORMATS = ['General', 'yyyy-mm-dd', 'hh:mm', '[h]:mm', '[mm]:ss', '[h]:mm:ss.000']


def styles():
    fmts = ''.join(f'<numFmt numFmtId="{170 + i}" formatCode="{escape(f)}"/>' for i, f in enumerate(FORMATS))
    xfs = ''.join(f'<xf numFmtId="{0 if i == 0 else 170 + i}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>'
                  for i in range(len(FORMATS)))
    return (f'{HEAD}<styleSheet xmlns="{NS}"><numFmts count="{len(FORMATS)}">{fmts}</numFmts>'
            '<fonts count="1"><font/></fonts><fills count="1"><fill><patternFill patternType="none"/></fill></fills><borders count="1"><border/></borders>'
            f'<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="{len(FORMATS)}">{xfs}</cellXfs>'
            '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>')


def cell(ref, v):
    """str -> text; (raw, style) -> the raw <v> text of a number, exactly as given."""
    if v is None:
        return ''
    if isinstance(v, tuple):
        return f'<c r="{ref}" s="{v[1]}"><v>{v[0]}</v></c>'
    return f'<c r="{ref}" t="inlineStr"><is><t>{escape(v)}</t></is></c>'


def sheet(rows, dimension):
    body = ''.join(f'<row r="{r}">' + ''.join(cell(f'{chr(64 + c)}{r}', v) for c, v in enumerate(row, 1)) + '</row>'
                   for r, row in enumerate(rows, 1) if any(v is not None for v in row))
    dim = f'<dimension ref="{dimension}"/>' if dimension else ''
    return f'{HEAD}<worksheet xmlns="{NS}">{dim}<sheetData>{body}</sheetData></worksheet>'


def write(name, sheets):
    parts = {
        '[Content_Types].xml': f'{HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                               '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                               '<Default Extension="xml" ContentType="application/xml"/>'
                               '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
                               '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
                               + ''.join(f'<Override PartName="/xl/worksheets/sheet{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
                                         for i in range(1, len(sheets) + 1)) + '</Types>',
        '_rels/.rels': f'{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                       f'<Relationship Id="rId1" Type="{REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        'xl/workbook.xml': f'{HEAD}<workbook xmlns="{NS}" xmlns:r="{REL}"><sheets>'
                           + ''.join(f'<sheet name="{escape(t)}" sheetId="{i}" r:id="rId{i}"/>' for i, (t, _, _) in enumerate(sheets, 1)) + '</sheets></workbook>',
        'xl/_rels/workbook.xml.rels': f'{HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
                                      + ''.join(f'<Relationship Id="rId{i}" Type="{REL}/worksheet" Target="worksheets/sheet{i}.xml"/>' for i in range(1, len(sheets) + 1))
                                      + f'<Relationship Id="rId{len(sheets) + 1}" Type="{REL}/styles" Target="styles.xml"/></Relationships>',
        'xl/styles.xml': styles(),
    }
    for i, (_, rows, dimension) in enumerate(sheets, 1):
        parts[f'xl/worksheets/sheet{i}.xml'] = sheet(rows, dimension)
    with zipfile.ZipFile(OUT / name, 'w', zipfile.ZIP_STORED) as z:
        for path, text in parts.items():
            z.writestr(zipfile.ZipInfo(path, (2024, 1, 1, 0, 0, 0)), text.encode('utf-8'))


def main():
    OUT.mkdir(exist_ok=True)
    # D17: the same 4 rows x 5 columns, only the <dimension> tag changes.
    rows = [['Company', 'Website', 'Country', 'Employees', 'Notes'],
            ['Siam Lotus Test', 'siamlotus-test.co.th', 'Thailand', ('250', 0), 'first'],
            ['Sao Mai Test', 'saomai-test.vn', 'Vietnam', ('40', 0), None],
            ['Kangaroo Paws Test', 'kpanalytics-test.com.au', 'Australia', None, 'last']]
    for name, dimension in [('correct', 'A1:E4'), ('a1', 'A1'), ('a1_c2', 'A1:C2'), ('oversized', 'A1:H10'), ('missing', None)]:
        write(f'dimension_{name}.xlsx', [('Research', rows, dimension)])
    # D6 (a number stored as "250.0" is a float in openpyxl, a plain number in exceljs), durations, sheet-title rule.
    simple = [['Company'], ['Skipped or kept by title']]
    write('cell_types.xlsx', [
        ('Research', [['Company', 'Employees', 'Fit score', 'Notes'],
                      ['Float Co', ('250.0', 0), ('4.0', 0), ('1000.0', 0)],
                      ['Int Co', ('250', 0), ('4', 0), ('1000', 0)],
                      ['Fraction Co', ('250.5', 0), ('4.25', 0), ('1E3', 0)],
                      ['Duration Co', ('0.4375', 3), ('1.5', 3), ('2.25', 3)],
                      ['Duration Co 2', ('0.03125', 4), ('10.000011574074075', 5), ('0', 3)],
                      ['Date Co', ('45306', 1), ('0.4375', 2), ('45306.5', 1)]], 'A1:D7'),
        ('Hướng dẫn', simple, 'A1:A2'),
        ('Instructions', simple, 'A1:A2'),
        ('My Lists', simple, 'A1:A2'),
        ('Target list', simple, 'A1:A2'),
        ('Listing', simple, 'A1:A2'),
        ('Pivot 2024', simple, 'A1:A2'),
    ])


if __name__ == '__main__':
    main()
