"""Reconcile two authorised school exports locally, then pipe minimal fields to Node."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys

import xlrd


def rows(file):
    book = xlrd.open_workbook(str(file), on_demand=True)
    try:
        sheet = book.sheet_by_index(0)
        labels = sheet.row_values(2)
        fields = ('学号', '姓名', '出生日期')
        if any(labels.count(k) != 1 for k in fields):
            raise ValueError('headers')
        indexes = [labels.index(k) for k in fields]
        result = {}
        for i in range(3, sheet.nrows):
            values = [sheet.cell_value(i, j) for j in indexes]
            if not all(isinstance(v, str) and v and v.strip() == v for v in values):
                raise ValueError('text fields')
            student_number, name, birth = values
            if student_number in result or len(birth) != 8:
                raise ValueError('duplicate or malformed record')
            datetime.datetime.strptime(birth, '%Y%m%d')
            result[student_number] = (name, birth)
        return result
    finally:
        book.release_resources()


def main():
    primary, enrolled, draft, output = map(Path, sys.argv[1:])
    manifest = json.loads(draft.read_text(encoding='utf-8-sig'))
    if hashlib.sha256(primary.read_bytes()).hexdigest() != manifest['sourceSha256']:
        raise ValueError('source mismatch')
    verified = rows(primary)
    records = manifest['records']
    if (not verified or verified != rows(enrolled) or len(verified) != len(records)
            or {r['studentNumber']: r['name'] for r in records} != {k: v[0] for k, v in verified.items()}):
        raise ValueError('roster mismatch')
    data = dict(termId=manifest['termId'], rows=[
        dict(studentNumber=key, name=name, birthDate=birth)
        for key, (name, birth) in verified.items()
    ])
    script = Path(__file__).with_name('stage-student-accounts.mjs')
    child = subprocess.run(['node', str(script), str(output.resolve())],
                           input=json.dumps(data, ensure_ascii=False).encode('utf-8'), check=False)
    return child.returncode


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as exc:
        # Spreadsheet exceptions may contain personal data.
        sys.exit('LOCAL_ROSTER_REJECTED ' + type(exc).__name__)
