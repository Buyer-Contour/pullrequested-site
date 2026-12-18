import argparse
import csv
import gzip
import io
import json
import re
import subprocess
import unicodedata
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
from zipfile import ZipFile


MIRROR = "https://dados-abertos-rf-cnpj.casadosdados.com.br/arquivos"
ESTABLISHMENTS = tuple(f"Estabelecimentos{i}.zip" for i in range(10))
COMPANIES = tuple(f"Empresas{i}.zip" for i in range(10))
STATES = set("AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO".split())
CNAES = {"5611201": "5611-2/01", "5611203": "5611-2/03", "5620104": "5620-1/04"}
INCORPORATED = {
    "2011", "2038", "2046", "2054", "2062", "2070", "2089", "2097", "2100",
    "2143", "2178", "2194", "2216", "2232", "2240", "2259", "2267", "2275",
    "2305", "2313", "2321", "2330",
}
SEGMENTS = {
    "pizza": r"pizz(?:a|as|aria|arias|eria|erias)",
    "sushi": r"sushi",
    "acai": r"acai",
    "cafe": r"caf(?:e|es|eteria|eterias)",
    "salgados": r"salgados?",
    "burger": r"(?:ham)?burg(?:er|ers|uer|ueres|ueria|uerias|eria|erias)",
    "churrasco": r"churrasc(?:o|os|aria|arias)",
    "pastel": r"past(?:el|eis|elaria|elarias)",
    "sorvete": r"sorvet(?:e|es|eria|erias)",
}
SEGMENT_CUE = re.compile(
    r"\b(?:" + "|".join(f"(?P<{name}>{pattern})" for name, pattern in SEGMENTS.items()) + r")\b"
)


def download(cache, source_url, name):
    path = cache / name
    if not path.exists():
        partial = path.with_suffix(".zip.part")
        subprocess.run(
            ["curl", "--fail", "--location", "--silent", "--show-error", "--retry", "2",
             "--continue-at", "-", "--output", str(partial), f"{source_url}/{name}"],
            check=True,
        )
        partial.replace(path)
    return path


def archive_rows(path, extension, snapshot_stamp):
    with ZipFile(path) as archive:
        members = [member for member in archive.namelist() if not member.endswith("/")]
        if len(members) != 1 or not members[0].endswith(f".{snapshot_stamp}.{extension}"):
            raise ValueError(f"{path}: expected one {snapshot_stamp}.{extension} member")
        # The Receita CNPJ layout is headerless, semicolon-delimited ISO-8859-1.
        with io.TextIOWrapper(archive.open(members[0]), encoding="latin-1", newline="") as stream:
            yield from csv.reader(stream, delimiter=";")


def find_establishments(path, snapshot_stamp, cutoff):
    matches = []
    locations = Counter()
    for row in archive_rows(path, "ESTABELE", snapshot_stamp):
        state, municipality = row[19:21]
        if state in STATES and municipality:
            locations[municipality, state] += 1
        if row[5] != "02" or row[11] not in CNAES or state == "EX":
            continue
        started = row[10]
        if cutoff <= started:
            matches.append((row[0], row[1], row[2], row[4], row[11], started, row[17], row[19], row[20]))
    return matches, locations


def find_companies(path, snapshot_stamp, basics):
    return {
        row[0]: (row[1], row[2])
        for row in archive_rows(path, "EMPRECSV", snapshot_stamp)
        if row[0] in basics
    }


def segment_signal(trade_name, business_name):
    text = unicodedata.normalize("NFKD", f"{trade_name} {business_name}".casefold())
    text = "".join(char for char in text if not unicodedata.combining(char))
    match = SEGMENT_CUE.search(text)
    return match.lastgroup if match else None


def build_rows(establishments, companies, municipalities):
    rows = []
    for basic, order, check, trade, cnae, started, neighborhood, state, municipality in establishments:
        business_name, legal_nature = companies[basic]
        if legal_nature not in INCORPORATED:
            continue
        cnpj = basic + order + check
        if not re.fullmatch(r"[0-9]{14}", cnpj):
            raise ValueError(f"Invalid CNPJ: {cnpj}")
        rows.append({
            "cnpj": cnpj,
            "business_name": business_name,
            "trade_name": trade or None,
            "primary_cnae": CNAES[cnae],
            "activity_start_date": date.fromisoformat(started).isoformat(),
            "neighborhood": neighborhood,
            "municipality_code": municipality,
            "city": municipalities[municipality],
            "state": state,
            "segment_signal": segment_signal(trade, business_name),
        })
    rows.sort(key=lambda row: (-date.fromisoformat(row["activity_start_date"]).toordinal(), row["cnpj"]))
    if len({row["cnpj"] for row in rows}) != len(rows):
        raise ValueError("Duplicate full CNPJs in the filtered snapshot")
    return rows


def verify_cotia(rows, expected_csv):
    with expected_csv.open(encoding="utf-8", newline="") as stream:
        expected = {row["cnpj"] for row in csv.DictReader(stream)}
    actual = {row["cnpj"] for row in rows if row["state"] == "SP" and row["municipality_code"] == "6361"}
    missing, extra = sorted(expected - actual), sorted(actual - expected)
    print(f"Cotia, SP: {len(actual)} actual / {len(expected)} expected; missing={missing}; extra={extra}", flush=True)
    return not missing and not extra


def write_module(output, rows, locations, snapshot_date, cutoff, source_url):
    json_rows = ",\n".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows)
    module = (
        "// Receita Federal CNPJ open data; generated by scripts/build-br-restaurants-snapshot.py.\n"
        f"// {source_url}/\n"
        f'export const snapshotDate = "{snapshot_date}";\n'
        f'export const activityStartFrom = "{cutoff}";\n'
        f'export const snapshotUrl = "{source_url}/";\n'
        "export const municipalities = "
        + json.dumps(locations, ensure_ascii=False, separators=(",", ":")) + ";\n"
        f"export default [\n{json_rows}\n];\n"
    ).encode("utf-8")
    output.write_bytes(module)
    municipalities = {(row["state"], row["municipality_code"]) for row in rows}
    print(f"{len(rows)} rows; {len(municipalities)} municipalities", flush=True)
    print(f"{output}: {len(module)} bytes raw; {len(gzip.compress(module, mtime=0))} bytes gzipped", flush=True)


def main():
    parser = argparse.ArgumentParser(description="Build a Brazilian new food-business snapshot from Receita CNPJ ZIPs.")
    parser.add_argument("--snapshot-date", type=date.fromisoformat, default="2026-12-12")
    parser.add_argument("--mirror-date", type=date.fromisoformat, default="2026-12-13")
    parser.add_argument("--cache-dir", type=Path, default=Path("/tmp/rf-cnpj"))
    parser.add_argument("--output", type=Path,
                        default=Path(__file__).resolve().parents[1] / "workers/br-restaurants-data.mjs")
    parser.add_argument("--verify-cotia", type=Path, metavar="CSV")
    args = parser.parse_args()

    cache = args.cache_dir / args.mirror_date.isoformat()
    cache.mkdir(parents=True, exist_ok=True)
    source_url = f"{MIRROR}/{args.mirror_date}"
    snapshot_stamp = f"D{args.snapshot_date.year % 10}{args.snapshot_date:%m%d}"
    cutoff = args.snapshot_date - timedelta(days=61)
    names = ("Municipios.zip", *ESTABLISHMENTS, *COMPANIES)
    with ThreadPoolExecutor(max_workers=6) as pool:
        files = dict(zip(names, pool.map(lambda name: download(cache, source_url, name), names)))
    municipalities = dict(archive_rows(files["Municipios.zip"], "MUNICCSV", snapshot_stamp))
    print(f"Reading {source_url}/ archives", flush=True)
    with ProcessPoolExecutor(max_workers=4) as pool:
        pending = [
            pool.submit(find_establishments, files[name], snapshot_stamp, cutoff.strftime("%Y%m%d"))
            for name in ESTABLISHMENTS
        ]
        establishments = []
        locations = Counter()
        for task in pending:
            matches, seen_locations = task.result()
            establishments.extend(matches)
            locations.update(seen_locations)
        basics = {row[0] for row in establishments}
        print(f"{len(establishments)} candidate establishments; joining {len(basics)} CNPJ roots", flush=True)
        pending = [pool.submit(find_companies, files[name], snapshot_stamp, basics) for name in COMPANIES]
        companies = {key: value for task in pending for key, value in task.result().items()}

    rows = build_rows(establishments, companies, municipalities)
    if args.verify_cotia and not verify_cotia(rows, args.verify_cotia):
        raise SystemExit("Cotia verification failed")
    # An occasional establishment has an inconsistent UF; municipality codes are national.
    municipality_states = {}
    for code, state in locations.keys():
        previous = municipality_states.get(code)
        if previous is None or locations[code, state] > locations[code, previous]:
            municipality_states[code] = state
    write_module(args.output, rows, [
        [code, state, municipalities[code]] for code, state in sorted(municipality_states.items())
        if code in municipalities
    ], args.snapshot_date, cutoff, source_url)


if __name__ == "__main__":
    main()
