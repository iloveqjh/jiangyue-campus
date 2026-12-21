"""Encode synthetic fixture grids as Excel 97–2003 workbooks.

Used only by make_supply_fixtures.mjs. Requires xlwt==1.3.0.
"""

import base64
from io import BytesIO
import json
import sys

import xlwt


def encode_workbook(sheet_name, grid):
    workbook = xlwt.Workbook(encoding="utf-8")
    sheet = workbook.add_sheet(sheet_name)
    for row_index, row in enumerate(grid):
        for column_index, value in enumerate(row):
            if value is not None:
                sheet.write(row_index, column_index, value)
    destination = BytesIO()
    workbook.save(destination)
    return base64.b64encode(destination.getvalue()).decode("ascii")


def main():
    payload = json.load(sys.stdin)
    encoded = [
        encode_workbook(payload["sheetName"], grid) for grid in payload["grids"]
    ]
    json.dump(encoded, sys.stdout)


if __name__ == "__main__":
    main()
