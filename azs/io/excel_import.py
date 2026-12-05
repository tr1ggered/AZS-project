from collections.abc import Iterator
from typing import BinaryIO
from xml.etree.ElementTree import ParseError
from zipfile import BadZipFile, ZipFile

from defusedxml.common import DefusedXmlException
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from openpyxl.workbook import Workbook

from azs.io.serialization import problem_from_dict

DEPOT_COLUMNS = {"Нефтебаза": "id", "Запас, м³": "stock"}
STATION_COLUMNS = {
    "АЗС": "id",
    "Начальный остаток, м³": "remaining",
    "Потребление, м³": "demand",
    "Страховой запас, м³": "safety",
    "Вместимость, м³": "capacity",
}
TARIFFS_SHEET = "Тарифы"
TARIFFS_HEADER = "Нефтебаза / АЗС, руб./м³"
MAX_ARCHIVE_CONTENT = 32 * 1024**2
MAX_SHEET_CELLS = 250_000


def _rows(workbook: Workbook, name: str) -> Iterator[tuple[int, list]]:
    sheet = next((item for item in workbook.worksheets if item.title == name), None)
    if sheet is None:
        raise ValueError(f"В книге нужен лист «{name}».")
    if (sheet.max_row or 1) * (sheet.max_column or 1) > MAX_SHEET_CELLS:
        raise ValueError(f"Лист «{name}» слишком большой для импорта.")

    for number, cells in enumerate(sheet.iter_rows(), start=1):
        if number * len(cells) > MAX_SHEET_CELLS:
            raise ValueError(f"Лист «{name}» слишком большой для импорта.")

        values = []
        for cell in cells:
            if cell.data_type in ("f", "e"):
                raise ValueError(
                    f"Лист «{name}», ячейка {cell.coordinate}: "
                    "вставьте готовое значение вместо формулы или ошибки Excel."
                )
            value = cell.value
            values.append((value.strip() or None) if isinstance(value, str) else value)

        while values and values[-1] is None:
            values.pop()
        if values:
            yield number, values


def _identifier(value: object, label: str) -> str:
    if not isinstance(value, str) or not value:
        raise ValueError(f"{label}: укажите текстовый идентификатор, например B1 или S1.")
    return value


def _records(workbook: Workbook, name: str, columns: dict[str, str]) -> dict[str, dict]:
    rows = _rows(workbook, name)
    _, headers = next(rows, (0, []))
    if len(headers) != len(columns) or set(headers) != columns.keys():
        expected = ", ".join(f"«{title}»" for title in columns)
        raise ValueError(f"Лист «{name}»: нужны столбцы {expected}.")

    fields = [columns[title] for title in headers]
    records = {}
    for number, values in rows:
        label = f"Лист «{name}», строка {number}"
        if len(values) != len(fields) or None in values:
            raise ValueError(f"{label}: заполните все столбцы таблицы.")
        record = dict(zip(fields, values, strict=True))
        identifier = _identifier(record["id"], label)
        if identifier in records:
            raise ValueError(f"{label}: повторяется идентификатор «{identifier}».")
        records[identifier] = record

    if not records:
        raise ValueError(f"Добавьте хотя бы одну строку данных на лист «{name}».")
    return records


def _tariffs(workbook: Workbook, depot_ids: list[str], station_ids: list[str]) -> list[list]:
    rows = _rows(workbook, TARIFFS_SHEET)
    _, headers = next(rows, (0, []))
    if not headers or headers[0] != TARIFFS_HEADER:
        raise ValueError(f"На листе «{TARIFFS_SHEET}» ячейка A1 должна содержать «{TARIFFS_HEADER}».")

    column_ids = [_identifier(value, f"Лист «{TARIFFS_SHEET}»") for value in headers[1:]]
    column_by_id = {identifier: index for index, identifier in enumerate(column_ids)}
    if len(column_by_id) != len(column_ids) or column_by_id.keys() != set(station_ids):
        raise ValueError(f"Лист «{TARIFFS_SHEET}»: укажите каждую АЗС в заголовке ровно один раз.")

    tariffs_by_depot = {}
    for number, values in rows:
        label = f"Лист «{TARIFFS_SHEET}», строка {number}"
        if len(values) != len(headers) or None in values:
            raise ValueError(f"{label}: укажите нефтебазу и тариф для каждой АЗС.")
        identifier = _identifier(values[0], label)
        if identifier not in depot_ids or identifier in tariffs_by_depot:
            raise ValueError(f"{label}: неизвестная или повторная нефтебаза «{identifier}».")
        tariffs_by_depot[identifier] = values[1:]

    if tariffs_by_depot.keys() != set(depot_ids):
        raise ValueError(f"Лист «{TARIFFS_SHEET}»: добавьте строку для каждой нефтебазы.")

    return [
        [tariffs_by_depot[depot_id][column_by_id[station_id]] for station_id in station_ids]
        for depot_id in depot_ids
    ]


def load_excel_scenario(source: BinaryIO) -> dict:
    """Прочитать сценарий из книги Excel и проверить его по правилам JSON-сценария."""
    try:
        with ZipFile(source) as archive:
            if sum(item.file_size for item in archive.infolist()) > MAX_ARCHIVE_CONTENT:
                raise ValueError("Книга Excel слишком большая для импорта.")

        source.seek(0)
        workbook = load_workbook(source, read_only=True, keep_links=False)
        try:
            depots = _records(workbook, "Нефтебазы", DEPOT_COLUMNS)
            stations = _records(workbook, "АЗС", STATION_COLUMNS)
            scenario = {
                "depots": list(depots.values()),
                "stations": list(stations.values()),
                "costs": _tariffs(workbook, list(depots), list(stations)),
            }
        finally:
            workbook.close()
    except (BadZipFile, DefusedXmlException, InvalidFileException, IndexError,
            KeyError, OSError, ParseError, RuntimeError) as error:
        raise ValueError("Не удалось прочитать книгу Excel. Выберите исправный файл .xlsx.") from error

    problem_from_dict(scenario)
    return scenario
