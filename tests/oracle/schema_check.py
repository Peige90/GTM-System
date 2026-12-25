# -*- coding: utf-8 -*-
"""Validator for the subset of JSON Schema (draft 2020-12) that src/domain/changeset.schema.json uses:
type, properties, required, additionalProperties, propertyNames, items, minItems/maxItems,
minLength/maxLength, minimum/maximum, pattern, enum, const, anyOf, oneOf, format (uuid, date, uri).
Dependency-free so the oracle job needs no extra hashed requirement. Errors carry JSON paths and
rule names only, never values. An unknown keyword is an error, so a schema change cannot pass silently.
"""
import datetime as dt
import re

KNOWN = {'$id', '$schema', 'title', 'description', 'type', 'properties', 'required', 'additionalProperties', 'propertyNames', 'items',
         'minItems', 'maxItems', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'pattern',
         'enum', 'const', 'anyOf', 'oneOf', 'format', 'default'}
UUID = re.compile(r'^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$')


def type_ok(t, v):
    if t == 'object':
        return isinstance(v, dict)
    if t == 'array':
        return isinstance(v, list)
    if t == 'string':
        return isinstance(v, str)
    if t == 'boolean':
        return isinstance(v, bool)
    if t == 'null':
        return v is None
    if t == 'integer':
        return isinstance(v, int) and not isinstance(v, bool) or (isinstance(v, float) and v.is_integer())
    if t == 'number':
        return isinstance(v, (int, float)) and not isinstance(v, bool)
    raise ValueError('unknown type ' + t)


def fmt_ok(f, v):
    if f == 'uuid':
        return bool(UUID.match(v))
    if f == 'date':
        try:
            dt.date.fromisoformat(v)
            return len(v) == 10
        except ValueError:
            return False
    if f == 'uri':
        return bool(re.match(r'^[A-Za-z][A-Za-z0-9+.-]*:', v))
    raise ValueError('unknown format ' + f)


def validate(schema, value, path='$'):
    errs = []
    unknown = set(schema) - KNOWN
    if unknown:
        return [f'{path}: unsupported keyword {sorted(unknown)[0]}']
    if 'type' in schema:
        types = schema['type'] if isinstance(schema['type'], list) else [schema['type']]
        if not any(type_ok(t, value) for t in types):
            return [f'{path}: type']
    if 'const' in schema and value != schema['const']:
        errs.append(f'{path}: const')
    if 'enum' in schema and value not in schema['enum']:
        errs.append(f'{path}: enum')
    if isinstance(value, str):
        n = len(value)
        if 'minLength' in schema and n < schema['minLength']:
            errs.append(f'{path}: minLength')
        if 'maxLength' in schema and n > schema['maxLength']:
            errs.append(f'{path}: maxLength')
        if 'pattern' in schema and not re.search(schema['pattern'], value):
            errs.append(f'{path}: pattern')
        if 'format' in schema and not fmt_ok(schema['format'], value):
            errs.append(f'{path}: format')
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        if 'minimum' in schema and value < schema['minimum']:
            errs.append(f'{path}: minimum')
        if 'maximum' in schema and value > schema['maximum']:
            errs.append(f'{path}: maximum')
        if 'exclusiveMinimum' in schema and value <= schema['exclusiveMinimum']:
            errs.append(f'{path}: exclusiveMinimum')
        if 'exclusiveMaximum' in schema and value >= schema['exclusiveMaximum']:
            errs.append(f'{path}: exclusiveMaximum')
    if isinstance(value, list):
        if 'minItems' in schema and len(value) < schema['minItems']:
            errs.append(f'{path}: minItems')
        if 'maxItems' in schema and len(value) > schema['maxItems']:
            errs.append(f'{path}: maxItems')
        if 'items' in schema:
            for i, x in enumerate(value):
                errs += validate(schema['items'], x, f'{path}[{i}]')
    if isinstance(value, dict):
        props = schema.get('properties', {})
        for k in schema.get('required', []):
            if k not in value:
                errs.append(f'{path}.{k}: required')
        for k, x in value.items():
            if 'propertyNames' in schema:
                errs += [e.replace(': ', ' (name): ', 1) for e in validate(schema['propertyNames'], k, f'{path}.<key>')]
            if k in props:
                errs += validate(props[k], x, f'{path}.{k}')
            elif schema.get('additionalProperties') is False:
                errs.append(f'{path}: additionalProperties')
            elif isinstance(schema.get('additionalProperties'), dict):
                errs += validate(schema['additionalProperties'], x, f'{path}.{k}')
    if 'anyOf' in schema and not any(not validate(s, value, path) for s in schema['anyOf']):
        errs.append(f'{path}: anyOf')
    if 'oneOf' in schema and sum(1 for s in schema['oneOf'] if not validate(s, value, path)) != 1:
        errs.append(f'{path}: oneOf')
    return errs
